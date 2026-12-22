import { useId, useState, useRef, useEffect, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { type CustomerPortalCustomerRow, type EventCustomerRenameResult, type EventCustomerRenamePreview, previewEventCustomerRenameMerge, executeEventCustomerRenameMerge, CustomerPortalConflictError, type CustomerPortalLinkSummary, sameCustomerPortalFieldPolicy, sameCustomerPortalNotice, sameCustomerPortalChatPermissions, updateCustomerPortalLink, CustomerPortalLockedError, type CustomerPortalTypedIntakeLinkSummary } from '../../lib/customer-portal.ts';
import { updateCustomerPortalIntakeLink } from '../../lib/customer-portal-intake.ts';
import { operationId } from '../../lib/id.ts';
import { syncRenamedCustomerSelectionMemory } from '../../lib/customer-selection-memory.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, Button, DialogFooter } from '../../ui/index.ts';
import { errorMessage, displayCustomerName, type ConfirmTarget, type ConfirmOutcome, isFuture, DAY_MS, validateNoticeInput } from './model.ts';
import { useDraftNoticeImages } from './NoticeEditor.tsx';
import { type LinkEditorProps, initialRules, useLinkAttempt, rulePayload, ruleExpiry, activeGrants, atomicControls, saveLegacyControls } from './rule-model.tsx';
import { LinkRuleEditor } from './LinkRuleEditor.tsx';
import { type IntakeFormRules, initialIntakeFormRules, buildIntakeSubmitPayload } from './intake-rules.ts';
import { IntakeRuleEditor } from './IntakeRuleEditor.tsx';

export function RenameCustomerDialog({ scope, customer, candidates, onClose, onSaved }: {
  scope: TaskManagementScope;
  customer: CustomerPortalCustomerRow;
  candidates: string[];
  onClose: () => void;
  onSaved: (result: EventCustomerRenameResult) => void;
}) {
  const { locale, t } = useTasksMessages();
  const listId = useId();
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<EventCustomerRenamePreview | null>(null);
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const save = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const sourceCustomerId = customer.customerId;
  useEffect(() => () => save.current?.abort(), []);
  useEffect(() => {
    if (!name.trim()) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const next = await previewEventCustomerRenameMerge(scope, { sourceCustomerId, targetName: name }, controller.signal);
        if (!controller.signal.aborted) setPreview(next);
      } catch (cause) {
        if (!controller.signal.aborted) setPreviewError(errorMessage(cause, t('cpdRenamePreviewError')));
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scope, sourceCustomerId, name, refreshKey, t]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || preview.mode === 'noop' || save.current) return;
    const controller = new AbortController();
    save.current = controller;
    setBusy(true);
    setError('');
    try {
      if (attempt.current?.key !== preview.previewKey) attempt.current = { key: preview.previewKey, id: operationId() };
      const result = await executeEventCustomerRenameMerge(scope, { sourceCustomerId, targetName: name,
        allowMerge: preview.mode === 'merge', previewKey: preview.previewKey }, attempt.current.id, controller.signal);
      if (!controller.signal.aborted) {
        syncRenamedCustomerSelectionMemory(scope, customer.customerName, result.targetName);
        onSaved(result);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(errorMessage(cause, t('cpdOpConfirmError')));
      if (cause instanceof CustomerPortalConflictError) {
        setPreview(null);
        setRefreshKey(value => value + 1);
      }
    } finally {
      save.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !save.current) onClose(); }}>
    <DialogContent className="portal-page__dialog-content" size="sm" scene="crisp" closeLabel={t('cpdCloseRenameAria')}>
      <form className="portal-page__form" onSubmit={submit}>
        <DialogHeader className="portal-page__dialog-header">
          <DialogTitle>{t('cpdRenameDialogTitle')}</DialogTitle>
          <DialogDescription>{t('cpdRenameDialogDesc', { name: displayCustomerName(customer.customerName, locale) })}</DialogDescription>
        </DialogHeader>
        <DialogBody className="portal-page__dialog-body">
          <label className="portal-page__field"><span>{t('cpdTargetCustomerLabel')}</span>
            <input autoFocus list={listId} value={name} disabled={busy} placeholder={t('cpdTargetCustomerPlaceholder')}
              onChange={event => { setName(event.target.value); setPreview(null); setPreviewError(''); setError(''); }} />
          </label>
          <datalist id={listId}>{candidates.map(candidate => <option key={candidate} value={candidate} />)}</datalist>
          <div className="portal-page__rename-preview" role="status" aria-live="polite">
            {preview ? <>
              {preview.mode === 'noop' ? t('cpdSameNameNotice') : preview.mode === 'merge'
                ? t('cpdMergeSummary', { source: preview.sourceTaskCount, target: preview.targetName, existing: preview.targetTaskCount })
                : t('cpdRenameSummary', { source: preview.sourceTaskCount, target: preview.targetName })}
              {preview.linkAction === 'transfer' && <p>{t('cpdLinkKeepSource')}</p>}
              {preview.linkAction === 'replace_expired' && <p>{t('cpdLinkRevokeExpiredTarget')}</p>}
              {preview.linkAction === 'keep' && <p>{t('cpdLinkKeepTarget')}</p>}
              {preview.linkAction === 'unavailable' && <p>{t('cpdLinkNeedRegenerate')}</p>}
              {preview.linkAction === 'revoke' && <p>{t('cpdLinkMergeChat')}</p>}
            </> : name.trim() && !previewError ? t('cpdLoadingPreview') : null}
          </div>
          {(previewError || error) && <p className="portal-page__error" role="alert">{previewError || error}</p>}
          {previewError && <Button type="button" variant="ghost" onClick={() => {
            setPreviewError(''); setRefreshKey(value => value + 1);
          }}>{t('cpdRePreviewBtn')}</Button>}
        </DialogBody>
        <DialogFooter className="portal-page__dialog-footer">
          <Button type="button" variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>{t('commonCancel')}</Button>
          <Button type="submit" variant={preview?.mode === 'merge' ? 'danger' : 'primary'} size="md" scene="crisp" loading={busy}
            disabled={!preview || preview.mode === 'noop' || busy}>{preview?.mode === 'merge' ? t('cpdConfirmMergeBtn') : t('cpdConfirmRenameBtn')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/* --------------------------------------------------------------------------
   Barrier-Free Rotate & Revoke Confirmation Dialog (No 4-Char Typing Puzzle)
   -------------------------------------------------------------------------- */
export function ConfirmDialog({
  confirm,
  onClose,
  onConfirm,
}: {
  confirm: ConfirmTarget | null;
  onClose: () => void;
  onConfirm: (confirm: ConfirmTarget, opId: string, expiresAt: string | null) => Promise<ConfirmOutcome>;
}) {
  const { locale, t } = useTasksMessages();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);
  const link = confirm?.link;
  const rotate = confirm?.kind === 'rotate';
  const extendsExpiry = Boolean(rotate && link?.expiresAt && !isFuture(link.expiresAt));

  useEffect(() => {
    attempt.current = undefined;
    setError('');
  }, [confirm]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirm || busy || submitting.current) return;
    const key = `${confirm.kind}:${confirm.link.linkId}:${confirm.link.revision}`;
    let opId: string;
    let expiresAt: string | null;
    if (attempt.current?.key === key) {
      ({ id: opId, expiresAt } = attempt.current);
    } else {
      opId = operationId();
      expiresAt =
        confirm.kind === 'rotate'
          ? !confirm.link.expiresAt
            ? null
            : isFuture(confirm.link.expiresAt)
              ? confirm.link.expiresAt
              : new Date(Date.now() + 30 * DAY_MS).toISOString()
          : null;
      attempt.current = { key, id: opId, expiresAt };
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const outcome = await onConfirm(confirm, opId, expiresAt);
      if (outcome.ok) {
        attempt.current = undefined;
        onClose();
      } else {
        if (outcome.terminal) attempt.current = undefined;
        if (outcome.message) setError(outcome.message);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={Boolean(confirm)}
      onOpenChange={next => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent className="portal-page__dialog-content" size="sm" scene="crisp" closeLabel={t('commonCancel')}>
        <form onSubmit={submit} className="portal-page__confirm portal-page__form" noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{rotate ? t('cpdRotateDialogTitle') : t('cpdRevokeDialogTitle')}</DialogTitle>
            <DialogDescription>
              {rotate
                ? t('cpdRotateDialogDesc', { name: displayCustomerName(link?.customerName, locale) })
                : t('cpdRevokeDialogDesc', { name: displayCustomerName(link?.customerName, locale) })}
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="portal-page__dialog-body">
          {link && (
            <div className="portal-page__confirm-target" data-kind={confirm?.kind}>
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>{displayCustomerName(link.customerName, locale)}</strong>
                <span>
                  {t('cpdTokenHintLabel')} <code className="ui-mono">{link.tokenHint}</code>
                </span>
              </div>
            </div>
          )}

          <ul className="portal-page__confirm-points">
            {rotate ? (
              <>
                <li>{t('cpdRotateBullet1')}</li>
                <li>{t('cpdRotateBullet2')}</li>
                <li>{t('cpdRotateBullet3')}</li>
                {extendsExpiry && <li>{t('cpdRotateBulletExpired')}</li>}
              </>
            ) : (
              <>
                <li>{t('cpdRevokeBullet1')}</li>
                <li>{t('cpdRevokeBullet2')}</li>
                {!confirm?.isOrphan && <li>{t('cpdRevokeBullet3')}</li>}
              </>
            )}
          </ul>

          {error && (
            <p className="portal-page__error" role="alert">
              {error}
            </p>
          )}

          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              {t('commonCancel')}
            </Button>
            <Button
              type="submit"
              variant={rotate ? 'primary' : 'danger'}
              size="md"
              scene="crisp"
              loading={busy}
              disabled={busy}
            >
              {rotate ? t('cplRegenerateLinkBtn') : t('cplRevokeLinkBtn')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------------------------
   Adjust Access Mode, Expiry, Field Policy & Notice Dialog
   -------------------------------------------------------------------------- */
export function SettingsDialog({ context, link, latest, onClose, onReload, onSaved }: {
  context: LinkEditorProps; link: CustomerPortalLinkSummary; latest?: CustomerPortalLinkSummary;
  onClose: () => void; onReload: (link: CustomerPortalLinkSummary) => void;
  onSaved: (link: CustomerPortalLinkSummary, partial?: string) => void;
}) {
  const { locale, t } = useTasksMessages();
  const [rules, setRules] = useState(() => initialRules(context, link));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const busy = saving || uploading || presetBusy;
  const uploads = useDraftNoticeImages(context.scope);
  const request = useRef<AbortController | null>(null);
  const getAttempt = useLinkAttempt();
  const stale = conflict || !latest || latest.status === 'revoked' || latest.revision !== link.revision;
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || request.current) return;
    const payload = rulePayload(rules, context);
    const noticeError = payload.noticeOverride && validateNoticeInput(payload.noticeOverride, locale);
    if (noticeError) return setError(noticeError);
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      const attempt = getAttempt(JSON.stringify([link.linkId, link.revision, payload, rules.expiry, rules.customExpiry,
        context.eventSettings.defaultExpiryDays]), () => ruleExpiry(rules, context, link, locale));
      const { policyMode, fieldPolicyOverride, noticeMode, noticeOverride } = payload;
      const quickPresetChanged = Boolean(
        context.supportsProductQuickPresets
        && (policyMode === 'custom'
          ? rules.showProductQuickPresets !== link.showProductQuickPresets
          : link.fieldPolicyOverride != null),
      );
      const baseChanged = payload.accessMode !== link.accessMode || attempt.expiresAt !== link.expiresAt
        || Boolean(fieldPolicyOverride) !== Boolean(link.fieldPolicyOverride)
        || (fieldPolicyOverride && !sameCustomerPortalFieldPolicy(fieldPolicyOverride, link.fieldPolicyOverride))
        || quickPresetChanged
        || Boolean(noticeOverride) !== Boolean(link.noticeOverride)
        || (noticeOverride && !sameCustomerPortalNotice(noticeOverride, link.noticeOverride));
      let updated = link;
      const controlsChanged = context.supportsStage8fControls && (payload.allowRealtimeImportOverride !== link.allowRealtimeImportOverride
        || payload.cutoffLocked !== link.cutoffLocked);
      const customChat = link.chatPermissionsOverride ?? Boolean(link.chatPermissions.length);
      const chatChanged = (context.supportsStage8mControls && (payload.chatPermissionsMode === 'custom') !== customChat)
        || ((payload.chatPermissions || !context.supportsStage8mControls)
          && !sameCustomerPortalChatPermissions(payload.chatPermissions, activeGrants(link.chatPermissions, context.chatRooms)));
      if (!baseChanged && !controlsChanged && !chatChanged) { setError(t('cpdNoChangesNotice')); return; }
      if (baseChanged || context.supportsStage8mControls) {
        updated = await updateCustomerPortalLink(context.scope, {
          linkId: link.linkId, expectedRevision: link.revision, accessMode: payload.accessMode,
          expiresAt: attempt.expiresAt, policyMode, fieldPolicyOverride, noticeMode, noticeOverride,
          ...(payload.showProductQuickPresets !== undefined ? { showProductQuickPresets: payload.showProductQuickPresets } : {}),
          ...atomicControls(payload, context, !chatChanged),
        }, attempt.id, controller.signal);
        uploads.commit(updated.noticeOverride?.images);
      }
      if (controller.signal.aborted) return;
      try {
        updated = await saveLegacyControls(context.scope, updated, payload, context, attempt, controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted) onSaved(updated, t('cpdLegacyPermsUnconfirmed') + errorMessage(cause, ''));
        return;
      }
      if (!controller.signal.aborted) onSaved(updated);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setConflict(true);
        context.onRefresh();
      }
      setError(errorMessage(cause, t('cpdUpdateLinkError')));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  return <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel={t('cpdCloseEditLinkAria')}>
      <form className="portal-page__form" onSubmit={submit} noValidate>
        <DialogHeader className="portal-page__dialog-header"><DialogTitle>{t('cpdEditLinkTitle')}</DialogTitle>
          <DialogDescription>{displayCustomerName(link.customerName, locale)} {t('cpdTokenHintInline', { hint: link.tokenHint })}</DialogDescription>
        </DialogHeader>
        <DialogBody className="portal-page__dialog-body">
          {stale && <div className="portal-page__error portal-page__error-row" role="alert"><span>{t('cpdLinkStateChangedWarn')}</span>
            {latest && latest.status !== 'revoked' && <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy}
              onClick={() => latest.revision !== link.revision ? onReload(latest) : context.onRefresh()}>{t('cpdLoadLatestSettingsBtn')}</Button>}
          </div>}
          <LinkRuleEditor context={context} rules={rules} setRules={setRules} link={link} scopeKind="existing_customer"
            busy={busy || stale} uploads={uploads} onUploadingChange={setUploading} onPresetBusyChange={setPresetBusy} />
          {error && <p className="portal-page__error" role="alert">{error}</p>}
        </DialogBody>
        <DialogFooter className="portal-page__dialog-footer">
          <Button type="button" variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>{t('commonCancel')}</Button>
          <Button type="submit" variant="primary" size="md" scene="crisp" loading={saving} disabled={busy || stale}>{t('cpdSaveSettingsBtn')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function EditIntakeDialog({
  context, link, latest, onClose, onReload, onSaved,
}: {
  context: LinkEditorProps;
  link: CustomerPortalTypedIntakeLinkSummary;
  latest?: CustomerPortalTypedIntakeLinkSummary;
  onClose: () => void;
  onReload: (next: CustomerPortalTypedIntakeLinkSummary) => void;
  onSaved: (updated: CustomerPortalTypedIntakeLinkSummary) => void;
}) {
  const { locale, t } = useTasksMessages();
  const [rules, setRules] = useState<IntakeFormRules>(() => initialIntakeFormRules(context, link));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const busy = saving || uploading || presetBusy;
  const uploads = useDraftNoticeImages(context.scope);
  const request = useRef<AbortController | null>(null);
  const attemptRef = useRef<{ key: string; id: string } | null>(null);
  const stale = conflict || !latest || latest.status === 'revoked' || latest.revision !== link.revision;
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || request.current) return;
    setError('');
    const built = buildIntakeSubmitPayload(rules, context, undefined, locale);
    if (!built.ok) { setError(built.error); return; }
    const payload = built.payload;
    const key = JSON.stringify(['intake:update', link.intakeId, link.revision, payload]);
    if (attemptRef.current?.key !== key) {
      attemptRef.current = { key, id: operationId() };
    }
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    try {
      const updated = await updateCustomerPortalIntakeLink(
        context.scope,
        { intakeId: link.intakeId, expectedRevision: link.revision, payload },
        attemptRef.current.id,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attemptRef.current = null;
      uploads.commit(updated.noticeOverride?.images);
      onSaved(updated);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setConflict(true);
        context.onRefresh();
      }
      setError(errorMessage(cause, t('cpdUpdateIntakeError')));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }}>
      <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel={t('cpdCloseEditIntakeAria')}>
        <form className="portal-page__form" onSubmit={submit} noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{t('cpdEditIntakeTitle')}</DialogTitle>
            <DialogDescription>
              {link.label || t('cplIntakeDefaultLabel', { hint: link.tokenHint })} {t('cpdClaimedInlineMeta', { count: link.claimCount })}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            {stale && (
              <div className="portal-page__error portal-page__error-row" role="alert">
                <span>{t('cpdIntakeStateChangedWarn')}</span>
                {latest && latest.status !== 'revoked' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    scene="crisp"
                    disabled={busy}
                    onClick={() => (latest.revision !== link.revision ? onReload(latest) : context.onRefresh())}
                  >
                    {t('cpdLoadLatestSettingsBtn')}
                  </Button>
                )}
              </div>
            )}
            <IntakeRuleEditor
              context={context}
              rules={rules}
              setRules={setRules}
              busy={busy || stale}
              uploads={uploads}
              onUploadingChange={setUploading}
              onPresetBusyChange={setPresetBusy}
            />
            {error && <p className="portal-page__error" role="alert">{error}</p>}
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
            <Button type="button" variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>{t('commonCancel')}</Button>
            <Button type="submit" variant="primary" size="md" scene="crisp" loading={saving} disabled={busy || stale}>{t('pqpSaveChangesBtn')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
