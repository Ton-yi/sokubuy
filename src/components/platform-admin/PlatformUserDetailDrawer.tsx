import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  useWorkspaceMessages,
  workspaceActivityStatusShortLabel,
  workspaceFormatTokyoDateTime,
  type WorkspaceMessageKey,
} from '../../i18n/workspace.ts';
import {
  getPlatformUserDetail,
  updatePlatformUserGovernance,
  type PlatformUserDetail,
  type PlatformUserGovernanceSaved,
  type PlatformUserGovernanceSaveInput,
  type PlatformUserSummary,
} from '../../lib/platform-admin-users.ts';
import { PlatformSuperAdminError } from '../../lib/platform-super-admin.ts';
import { Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogTitle } from '../../ui/index.ts';

const NOTE_MAX = 1000;
const REASON_MAX = 300;

/* Mirrors the shared team / event role wording; unknown roles fall back to the raw value. */
const ROLE_KEYS: Partial<Record<string, WorkspaceMessageKey>> = {
  owner: 'roleOwner', admin: 'roleAdmin', lead: 'roleAdmin',
  member: 'roleMember', runner: 'roleMember', viewer: 'roleMember', guest: 'roleMember',
};

type SaveKind = 'note' | 'governance';
type GovernancePatch = Partial<Pick<PlatformUserGovernanceSaveInput, 'isSuspended' | 'suspendReason' | 'adminNote'>>;

/* ---------- Shared identity pieces (also used by the directory rows) ---------- */

export function UserAvatar({ user, large = false }: {
  user: Pick<PlatformUserSummary, 'displayName' | 'email' | 'fallbackAvatarUrl'>;
  large?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = user.fallbackAvatarUrl;
  const showImage = url !== null && url !== failedUrl && /^https:\/\//i.test(url);
  const initial = (Array.from(user.displayName.trim() || user.email.trim())[0] ?? '?').toUpperCase();
  return (
    <span className="pau-avatar" data-large={large ? 'true' : undefined} aria-hidden="true">
      {showImage
        ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />
        : initial}
    </span>
  );
}

export function UserStatusPills({ user }: { user: Pick<PlatformUserSummary, 'isSuperAdmin' | 'isSuspended'> }) {
  const { t } = useWorkspaceMessages();
  return (
    <>
      {user.isSuperAdmin ? <span className="pau-pill" data-tone="accent">{t('psaUsersBadgeSuperAdmin')}</span> : null}
      {user.isSuspended ? <span className="pau-pill" data-tone="danger">{t('psaUsersBadgeSuspended')}</span> : null}
      {!user.isSuperAdmin && !user.isSuspended ? <span className="pau-pill" data-tone="ok">{t('psaUsersBadgeActive')}</span> : null}
    </>
  );
}

/* ---------- Drawer shell ---------- */

type DrawerProps = {
  client: SupabaseClient;
  currentUserId: string;
  /** Kept after closing so the exit transition still has content to show. */
  target: PlatformUserSummary | null;
  open: boolean;
  onClose: () => void;
  onSaved: (saved: PlatformUserGovernanceSaved) => void;
  /** Asks the directory to refetch, e.g. after a version conflict. */
  onReloadList: () => void;
  onBusyChange?: (busy: boolean) => void;
};

export function PlatformUserDetailDrawer({ target, open, onClose, onBusyChange, ...panelProps }: DrawerProps) {
  const [busy, setBusy] = useState(false);
  const reportBusy = (next: boolean) => {
    setBusy(next);
    onBusyChange?.(next);
  };
  return (
    <Dialog open={open && target !== null} onOpenChange={next => { if (!next && !busy) onClose(); }}>
      <DialogContent size="lg" scene="crisp" scrollable showClose className="pau-drawer-content">
        {target ? <UserDetailPanel key={target.userId} {...panelProps} target={target} onBusyChange={reportBusy} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/* ---------- Drawer content: owns loading, drafts and saves for one user ---------- */

type PanelProps = Pick<DrawerProps, 'client' | 'currentUserId' | 'onSaved' | 'onReloadList'> & {
  target: PlatformUserSummary;
  onBusyChange: (busy: boolean) => void;
};

function UserDetailPanel({ client, currentUserId, target, onSaved, onReloadList, onBusyChange }: PanelProps) {
  const { t, locale } = useWorkspaceMessages();
  const confirmTitleId = useId();
  const [detail, setDetail] = useState<PlatformUserDetail | null>(null);
  const [loadError, setLoadError] = useState('');
  const [reloadSeq, setReloadSeq] = useState(0);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState<SaveKind | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    getPlatformUserDetail(client, currentUserId, target.userId, controller.signal)
      .then(next => {
        if (controller.signal.aborted) return;
        setDetail(next);
        setNote(next.adminNote);
        setReason(next.suspendReason);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, [client, currentUserId, target.userId, reloadSeq]);

  const reload = () => {
    setDetail(null);
    setLoadError('');
    setSaveError(null);
    setSavedNotice(false);
    setConfirming(false);
    setReloadSeq(seq => seq + 1);
  };

  const saveControllerRef = useRef<AbortController | null>(null);
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;

  useEffect(() => () => {
    saveControllerRef.current?.abort();
    saveControllerRef.current = null;
    onBusyRef.current(false);
  }, []);

  /* Each action writes only its own fields; the other draft stays in place, still unsaved. */
  const save = async (kind: SaveKind, patch: GovernancePatch) => {
    if (!detail || saving) return;
    saveControllerRef.current?.abort();
    const controller = new AbortController();
    saveControllerRef.current = controller;
    setSaving(kind);
    setSaveError(null);
    setSavedNotice(false);
    onBusyRef.current(true);
    try {
      const saved = await updatePlatformUserGovernance(client, currentUserId, {
        userId: detail.userId,
        expectedVersion: detail.version,
        isSuspended: detail.isSuspended,
        suspendReason: detail.suspendReason,
        adminNote: detail.adminNote,
        ...patch,
      }, controller.signal);
      if (controller.signal.aborted) return;
      setDetail({ ...detail, ...saved });
      if (kind === 'note') setNote(saved.adminNote);
      else setReason(saved.suspendReason);
      setConfirming(false);
      setSavedNotice(true);
      onSaved(saved);
    } catch (error) {
      if (controller.signal.aborted) return;
      setSaveError({
        message: error instanceof Error ? error.message : String(error),
        conflict: error instanceof PlatformSuperAdminError && error.isConflict,
      });
    } finally {
      if (saveControllerRef.current === controller) {
        saveControllerRef.current = null;
        setSaving(null);
        onBusyRef.current(false);
      }
    }
  };

  const user = detail ?? target;
  const name = user.displayName.trim() || t('commonUnnamed');
  const roleLabel = (role: string, key = ROLE_KEYS[role]) => (key ? t(key) : role);
  const formatDate = (iso: string | null, empty = '—') => (iso ? workspaceFormatTokyoDateTime(iso, locale) : empty);
  const suspended = detail?.isSuspended ?? false;
  const isProtected = user.isSuperAdmin || user.userId === currentUserId;
  const noteDirty = detail !== null && note.trim() !== detail.adminNote;
  const reasonDirty = detail !== null && reason.trim() !== detail.suspendReason;

  return (
    <>
      <DialogCompactHeader className="pau-drawer-header">
        <UserAvatar user={user} large />
        <div className="pau-drawer-identity">
          <DialogDescription className="pau-drawer-eyebrow">{t('psaUserDetailTitle')}</DialogDescription>
          <div className="pau-name-line">
            <DialogTitle className="pau-drawer-name">{name}</DialogTitle>
            <UserStatusPills user={user} />
          </div>
          <span className="pau-sub ui-mono" title={user.userId}>{user.userId.slice(0, 8)}</span>
        </div>
      </DialogCompactHeader>

      {saveError ? (
        <div className="pau-notice pau-notice--bar" data-tone="danger" role="alert">
          <ShieldAlert size={15} aria-hidden="true" /><span>{saveError.message}</span>
          {saveError.conflict ? (
            <Button size="sm" onClick={() => { reload(); onReloadList(); }}>
              <RefreshCw size={13} aria-hidden="true" />{t('commonReload')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {savedNotice ? (
        <div className="pau-notice pau-notice--bar" data-tone="ok" role="status">
          <Check size={15} aria-hidden="true" /><span>{t('psaUserDetailSavedNotice')}</span>
        </div>
      ) : null}

      <DialogScrollBody className="pau-drawer-body">
        <section className="pau-section">
          <h3>{t('psaUserDetailBasicHeading')}</h3>
          <dl className="pau-facts">
            <div><dt>{t('psaUserDetailEmailLabel')}</dt><dd>{user.email || '—'}</dd></div>
            <div><dt>{t('psaUserDetailProviderLabel')}</dt><dd>{user.authProvider}</dd></div>
            <div><dt>{t('psaUserDetailCreatedLabel')}</dt><dd className="ui-num">{formatDate(user.createdAt)}</dd></div>
            <div><dt>{t('psaUserDetailLastSignInLabel')}</dt><dd className="ui-num">{formatDate(user.lastSignInAt, t('psaUsersNeverSignedIn'))}</dd></div>
          </dl>
        </section>

        {loadError ? (
          <div className="pau-notice" data-tone="danger" role="alert">
            <ShieldAlert size={15} aria-hidden="true" /><span>{loadError}</span>
            <Button size="sm" onClick={reload}>{t('commonRetry')}</Button>
          </div>
        ) : null}
        {!detail && !loadError ? <p className="pau-placeholder" role="status">{t('psaUserDetailLoading')}</p> : null}

        {detail ? (
          <>
            <section className="pau-section">
              <h3>{t('psaUserDetailTeamsHeading', { count: detail.teams.length })}</h3>
              {detail.teams.length === 0 ? <p className="pau-empty">{t('psaUserDetailTeamsEmpty')}</p> : (
                <ul className="pau-entries">
                  {detail.teams.map(team => (
                    <li key={team.teamId}>
                      <strong>{team.teamName || t('commonUnnamed')}</strong>
                      <span className="pau-pill">{roleLabel(team.role)}</span>
                      <span className="pau-sub">
                        <span className="ui-mono">{team.membershipKind}</span>
                        {team.joinedAt ? <span className="ui-num">{formatDate(team.joinedAt)}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="pau-section">
              <h3>{t('psaUserDetailEventsHeading', { count: detail.recentEvents.length })}</h3>
              {detail.recentEvents.length === 0 ? <p className="pau-empty">{t('psaUserDetailEventsEmpty')}</p> : (
                <ul className="pau-entries">
                  {detail.recentEvents.map(event => (
                    <li key={event.eventId}>
                      <strong>{event.eventName || t('commonUnnamed')}</strong>
                      <span className="pau-pill">{workspaceActivityStatusShortLabel(event.status, locale)}</span>
                      <span className="pau-sub">
                        <span>{event.teamName || t('commonUnnamed')}</span>
                        <span>{roleLabel(event.role)}</span>
                        {event.startsAt ? <span className="ui-num">{formatDate(event.startsAt)}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="pau-section">
              <h3>{t('psaUserDetailNoteHeading')}</h3>
              <textarea
                className="pau-input" rows={4} maxLength={NOTE_MAX} value={note} readOnly={saving !== null}
                aria-label={t('psaUserDetailNoteHeading')} placeholder={t('psaUserDetailNotePlaceholder')}
                onChange={event => { setNote(event.target.value); setSavedNotice(false); }}
              />
              <div className="pau-actions">
                <span className="pau-counter ui-num" aria-hidden="true">{note.length} / {NOTE_MAX}</span>
                <Button
                  size="sm" loading={saving === 'note'} disabled={!noteDirty || saving !== null}
                  onClick={() => void save('note', { adminNote: note })}
                >
                  {saving === 'note' ? t('psaUserDetailSavingBtn') : t('psaUserDetailSaveNoteBtn')}
                </Button>
              </div>
            </section>

            {isProtected ? (
              <section className="pau-section">
                <h3>{t('psaUserDetailGovernanceHeading')}</h3>
                <p className="pau-notice"><ShieldCheck size={15} aria-hidden="true" /><span>{t('psaUserDetailProtectedHint')}</span></p>
              </section>
            ) : (
              <section className="pau-section pau-section--danger" data-zone="danger">
                <h3>{t('psaUserDetailGovernanceHeading')}</h3>
                <label className="pau-field">
                  <span>{t('psaUserDetailReasonLabel')}</span>
                  <textarea
                    className="pau-input" rows={2} maxLength={REASON_MAX} value={reason} readOnly={saving !== null}
                    placeholder={t('psaUserDetailReasonPlaceholder')}
                    onChange={event => { setReason(event.target.value); setSavedNotice(false); }}
                  />
                </label>
                {confirming ? (
                  <div className="pau-confirm-box" data-tone={suspended ? 'accent' : 'danger'} role="group" aria-labelledby={confirmTitleId}>
                    <strong id={confirmTitleId}>{t(suspended ? 'psaUserDetailRestoreConfirmTitle' : 'psaUserDetailSuspendConfirmTitle', { name })}</strong>
                    <p>{t(suspended ? 'psaUserDetailRestoreConfirmDesc' : 'psaUserDetailSuspendConfirmDesc')}</p>
                    <div className="pau-actions">
                      <Button size="sm" autoFocus disabled={saving !== null} onClick={() => setConfirming(false)}>{t('psaUserDetailCancelBtn')}</Button>
                      <Button
                        size="sm" variant={suspended ? 'primary' : 'danger'}
                        loading={saving === 'governance'} disabled={saving !== null}
                        onClick={() => void save('governance', { isSuspended: !suspended, suspendReason: suspended ? '' : reason })}
                      >
                        {t(saving === 'governance' ? 'psaUserDetailSavingBtn' : suspended ? 'psaUserDetailRestoreConfirmBtn' : 'psaUserDetailSuspendConfirmBtn')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="pau-actions">
                    {suspended && reasonDirty ? (
                      <Button size="sm" loading={saving === 'governance'} disabled={saving !== null} onClick={() => void save('governance', { suspendReason: reason })}>
                        {t('commonSave')}
                      </Button>
                    ) : null}
                    <Button
                      size="sm" className={suspended ? undefined : 'pau-danger-outline'}
                      disabled={saving !== null} onClick={() => setConfirming(true)}
                    >
                      {t(suspended ? 'psaUserDetailRestoreStartBtn' : 'psaUserDetailSuspendStartBtn')}
                    </Button>
                  </div>
                )}
              </section>
            )}
          </>
        ) : null}
      </DialogScrollBody>
    </>
  );
}
