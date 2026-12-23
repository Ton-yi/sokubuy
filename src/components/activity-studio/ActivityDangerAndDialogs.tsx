import { useEffect, useId, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, Archive, Shield, Trash2 } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/index.ts';
import {
  batchArchiveTeamEvents,
  batchDeleteTeamEvents,
  classifyBatchDeletion,
  deleteTeamEvent,
} from '../../lib/activity-lifecycle.ts';
import { getLocale } from '../../i18n/index.ts';
import {
  getWorkspaceTranslator,
  useWorkspaceMessages,
  workspaceActivityStatusLabel,
  workspaceFormatRecordCountsSummary,
} from '../../i18n/workspace.ts';
import type {
  ActivityBatchActionDialogProps,
  ActivityDeleteDialogProps,
  ActivitySettingsPanelProps,
} from './ActivityMgmtTypes.tsx';

export function ActivityDangerSection({ client, userId, teamId, event, disabled, onUpdated, onDeleted, onBusy }: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onUpdated: () => void;
  onDeleted?: (eventId: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t, locale } = useWorkspaceMessages();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState('');
  const canManageLifecycle = event.canManageLifecycle ?? event.canManage;

  if (!canManageLifecycle) return null;

  const alreadyArchived = event.status === 'archived';

  async function archive() {
    setArchiving(true); setError(''); onBusy(true);
    try {
      await batchArchiveTeamEvents(client, userId, teamId, [event.id]);
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtArchiveErr'));
    } finally {
      setArchiving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section activity-danger-section" aria-labelledby={`${event.id}-danger`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-danger`} style={{ color: 'var(--ui-danger-fg)' }}>
          <Shield size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('mgmtDangerHeading')}
        </h3>
        <small>{workspaceFormatRecordCountsSummary(event.recordCounts, locale)}</small>
      </div>
      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      <div className="activity-danger-rows">
        <div className="activity-danger-row">
          <span className="activity-row-text">
            <strong><Archive size={14} aria-hidden="true" />{t('mgmtArchiveTitle')}<span className="activity-pill" data-tone="ok">{t('mgmtRecommendedBadge')}</span></strong>
            <small>{alreadyArchived ? t('mgmtAlreadyArchived') : t('mgmtArchiveDesc')}</small>
          </span>
          <Button variant="secondary" size="sm" scene="crisp"
            disabled={disabled || archiving || alreadyArchived}
            loading={archiving}
            onClick={() => void archive()}>
            <Archive size={13} aria-hidden="true" />{t('mgmtArchiveTitle')}
          </Button>
        </div>
        <div className="activity-danger-row" data-tone="danger">
          <span className="activity-row-text">
            <strong><Trash2 size={14} aria-hidden="true" />{t('mgmtDeleteTitle')}</strong>
            <small>{t('mgmtDeleteDesc')}</small>
          </span>
          <Button variant="danger" size="sm" scene="crisp" disabled={disabled || archiving}
            onClick={() => setDeleteOpen(true)}>
            <Trash2 size={13} aria-hidden="true" />{t('mgmtDeleteBtnEllipsis')}
          </Button>
        </div>
      </div>

      <ActivityDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}
        client={client} userId={userId} teamId={teamId}
        target={{ id: event.id, name: event.name, status: event.status, recordCounts: event.recordCounts }}
        onDeleted={id => { setDeleteOpen(false); onDeleted?.(id); }}
        onArchived={() => { setDeleteOpen(false); onUpdated(); }}
        onBusyChange={onBusy} />
    </section>
  );
}

export function ActivityDeleteDialog({
  open, onOpenChange, client, userId, teamId, target, onDeleted, onArchived, onBusyChange,
}: ActivityDeleteDialogProps) {
  const { t, locale } = useWorkspaceMessages();
  const [confirmInput, setConfirmInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputId = useId();

  useEffect(() => {
    setConfirmInput('');
    setError('');
  }, [open, target?.id]);

  if (!target) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="sm" scene="crisp">
          <DialogHeader>
            <DialogTitle>{t('mgmtDeleteDialogTitle')}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <p className="activity-panel-help">{t('mgmtSelectEventFirst')}</p>
          </DialogBody>
        </DialogContent>
      </Dialog>
    );
  }

  const isProtected = !target.recordCounts || target.recordCounts.hasRecords;

  async function doDelete(force: boolean) {
    if (!target) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      await deleteTeamEvent(client, userId, teamId, target.id, force ? confirmInput.trim() : undefined);
      onDeleted(target.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtDeleteErr'));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  async function doArchive() {
    if (!target) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      await batchArchiveTeamEvents(client, userId, teamId, [target.id]);
      onArchived?.(target.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtArchiveErr'));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <DialogContent size="md" scene="crisp">
        <DialogHeader>
          <DialogTitle>{isProtected ? t('mgmtConfirmDeleteProtected') : t('mgmtConfirmDeleteEmpty')}</DialogTitle>
          <DialogDescription>{target.name}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {isProtected ? (
            <>
              <div className="activity-delete-callout" role="alert">
                <strong><AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  {target.recordCounts ? t('mgmtDeleteHasRecords') : t('mgmtDeleteRecordsUnknown')}
                </strong>
                <span>{workspaceFormatRecordCountsSummary(target.recordCounts, locale)}</span>
                <span>{t('mgmtDeleteArchiveSuggest')}</span>
              </div>
              <p className="activity-panel-help" style={{ marginTop: 10 }}>
                {t('mgmtDeleteTypeNamePrefix')}
                「<strong>{target.name}</strong>」{t('mgmtDeleteTypeNameSuffix')}
              </p>
              <div className="activity-panel-field" style={{ marginTop: 8 }}>
                <label htmlFor={inputId}>{t('mgmtDeleteConfirmInputLabel')}</label>
                <input id={inputId} type="text" className="activity-delete-input" autoComplete="off"
                  value={confirmInput} disabled={busy}
                  placeholder={target.name}
                  onChange={ev => setConfirmInput(ev.currentTarget.value)} />
              </div>
            </>
          ) : (
            <p className="activity-panel-help">{t('mgmtDeleteEmptyDirectDesc')}</p>
          )}
          {error && <p className="activity-panel-alert" role="alert" style={{ marginTop: 10 }}>{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => onOpenChange(false)}>{t('commonCancel')}</Button>
          {isProtected ? (
            <>
              {onArchived && (
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void doArchive()}>
                  <Archive size={13} aria-hidden="true" />{t('mgmtSwitchToArchiveBtn')}
                </Button>
              )}
              <Button variant="danger" size="sm" scene="crisp"
                disabled={busy || confirmInput.trim() !== target.name}
                loading={busy}
                onClick={() => void doDelete(true)}>
                <Trash2 size={13} aria-hidden="true" />{t('mgmtForceDeleteBtn')}
              </Button>
            </>
          ) : (
            <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
              onClick={() => void doDelete(false)}>
              <Trash2 size={13} aria-hidden="true" />{t('commonConfirmDelete')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ActivityBatchActionDialog({
  open, mode, onOpenChange, client, userId, teamId, targets, onCompleted, onBusyChange,
}: ActivityBatchActionDialogProps) {
  const { t, locale } = useWorkspaceMessages();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setError(''); }, [open, mode, targets]);

  const classification = useMemo(() => classifyBatchDeletion(targets), [targets]);
  const totalCount = targets.length;
  const displayList = targets.slice(0, 10);

  async function archiveAll(ids: readonly string[]) {
    if (!ids.length) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      const result = await batchArchiveTeamEvents(client, userId, teamId, ids);
      onCompleted({
        action: 'archive',
        ids: result.archivedIds,
        message: getWorkspaceTranslator(getLocale())('mgmtBatchArchivedNotice', { count: result.archivedCount }),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtBatchArchiveErr'));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  async function deleteAll(ids: readonly string[]) {
    if (!ids.length) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      const result = await batchDeleteTeamEvents(client, userId, teamId, ids);
      onCompleted({
        action: 'delete',
        ids: result.deletedIds,
        message: getWorkspaceTranslator(getLocale())('mgmtBatchDeletedNotice', { count: result.deletedCount }),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtBatchDeleteErr'));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <DialogContent size="lg" scene="crisp">
        <DialogHeader>
          <DialogTitle>{mode === 'archive' ? t('mgmtBatchArchiveDialogTitle') : t('mgmtBatchDeleteDialogTitle')}</DialogTitle>
          <DialogDescription>
            {mode === 'archive' ? t('mgmtBatchArchiveDesc') : t('mgmtBatchDeleteDesc')}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {mode === 'archive' ? (
            <>
              <p className="activity-panel-help">{t('mgmtBatchSelectedListLabel', { count: totalCount })}</p>
              <ul className="activity-dialog-list">
                {displayList.map(entry => (
                  <li key={entry.id}>
                    <span>{entry.name}</span>
                    <small>{workspaceActivityStatusLabel(entry.status, locale)}</small>
                  </li>
                ))}
              </ul>
              {totalCount > displayList.length && (
                <p className="activity-panel-help">{t('mgmtBatchOverflowTail', { count: totalCount })}</p>
              )}
            </>
          ) : (
            <>
              {classification.protected.length > 0 && (
                <div className="activity-delete-callout" role="alert">
                  <strong><AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                    {t('mgmtBatchBlockedCount', { count: classification.protected.length })}
                  </strong>
                  <ul className="activity-dialog-list" style={{ maxHeight: 180 }}>
                    {classification.protected.slice(0, 10).map(entry => (
                      <li key={entry.id}>
                        <span>{entry.name}</span>
                        <small>{workspaceFormatRecordCountsSummary(entry.recordCounts, locale)}</small>
                      </li>
                    ))}
                  </ul>
                  <span>{t('mgmtBatchBlockedHint')}</span>
                </div>
              )}
              {classification.empty.length > 0 && (
                <>
                  <p className="activity-panel-help" style={{ marginTop: 10 }}>
                    {t('mgmtBatchDeletableEmpty', { count: classification.empty.length })}
                  </p>
                  <ul className="activity-dialog-list">
                    {classification.empty.slice(0, 10).map(entry => (
                      <li key={entry.id}>
                        <span>{entry.name}</span>
                        <small>{t('mgmtRecordsEmpty')}</small>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          {error && <p className="activity-panel-alert" role="alert" style={{ marginTop: 10 }}>{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => onOpenChange(false)}>{t('commonCancel')}</Button>
          {mode === 'archive' ? (
            <Button variant="primary" size="sm" scene="crisp" disabled={busy || totalCount === 0} loading={busy}
              onClick={() => void archiveAll(targets.map(item => item.id))}>
              <Archive size={13} aria-hidden="true" />{t('mgmtBatchConfirmArchive', { count: totalCount })}
            </Button>
          ) : (
            <>
              {classification.protected.length > 0 && (
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy}
                  onClick={() => void archiveAll(classification.protected.map(e => e.id))}>
                  <Archive size={13} aria-hidden="true" />
                  {classification.empty.length === 0
                    ? t('mgmtBatchSwitchAllToArchive', { count: classification.protected.length })
                    : t('mgmtBatchSwitchProtectedToArchive', { count: classification.protected.length })}
                </Button>
              )}
              {classification.empty.length > 0 && classification.protected.length > 0 && (
                <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void deleteAll(classification.empty.map(e => e.id))}>
                  <Trash2 size={13} aria-hidden="true" />{t('mgmtBatchDeleteOnlyEmpty', { count: classification.empty.length })}
                </Button>
              )}
              {classification.protected.length === 0 && classification.empty.length > 0 && (
                <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void deleteAll(classification.empty.map(e => e.id))}>
                  <Trash2 size={13} aria-hidden="true" />{t('mgmtBatchConfirmDeleteEmpty', { count: classification.empty.length })}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
