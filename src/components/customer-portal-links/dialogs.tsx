import { useId, useState, useRef, useEffect, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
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
        if (!controller.signal.aborted) setPreviewError(errorMessage(cause, '无法读取改名预览。'));
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scope, sourceCustomerId, name, refreshKey]);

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
      setError(errorMessage(cause, '无法确认操作结果，请重试。'));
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
    <DialogContent className="portal-page__dialog-content" size="sm" scene="crisp" closeLabel="关闭客户名修改">
      <form className="portal-page__form" onSubmit={submit}>
        <DialogHeader className="portal-page__dialog-header">
          <DialogTitle>修改／合并客户名</DialogTitle>
          <DialogDescription>修改「{displayCustomerName(customer.customerName)}」在本活动中的名称。</DialogDescription>
        </DialogHeader>
        <DialogBody className="portal-page__dialog-body">
          <label className="portal-page__field"><span>目标客户名</span>
            <input autoFocus list={listId} value={name} disabled={busy} placeholder="输入新名，或选择本活动客户"
              onChange={event => { setName(event.target.value); setPreview(null); setPreviewError(''); setError(''); }} />
          </label>
          <datalist id={listId}>{candidates.map(candidate => <option key={candidate} value={candidate} />)}</datalist>
          <div className="portal-page__rename-preview" role="status" aria-live="polite">
            {preview ? <>
              {preview.mode === 'noop' ? '客户名称相同，无需修改。' : preview.mode === 'merge'
                ? <>将 {preview.sourceTaskCount} 项任务并入「{preview.targetName}」（已有 {preview.targetTaskCount} 项）。同摊备注重复时保留目标客户的备注。</>
                : <>将本活动的 {preview.sourceTaskCount} 项任务改挂到「{preview.targetName}」。</>}
              {preview.linkAction === 'transfer' && <p>原分享网址继续有效。</p>}
              {preview.linkAction === 'replace_expired' && <p>目标客户的过期网址将撤销，原客户的分享网址继续有效。</p>}
              {preview.linkAction === 'keep' && <p>目标客户的分享网址继续有效。</p>}
              {preview.linkAction === 'unavailable' && <p>修改后客户没有可用的分享网址，需要重新生成。</p>}
              {preview.linkAction === 'revoke' && <p>原分享网址将失效。保留目标客户的网址，并补入尚未授权的聊天室。</p>}
            </> : name.trim() && !previewError ? '正在读取预览…' : null}
          </div>
          {(previewError || error) && <p className="portal-page__error" role="alert">{previewError || error}</p>}
          {previewError && <Button type="button" variant="ghost" onClick={() => {
            setPreviewError(''); setRefreshKey(value => value + 1);
          }}>重新预览</Button>}
        </DialogBody>
        <DialogFooter className="portal-page__dialog-footer">
          <Button type="button" variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant={preview?.mode === 'merge' ? 'danger' : 'primary'} size="md" scene="crisp" loading={busy}
            disabled={!preview || preview.mode === 'noop' || busy}>{preview?.mode === 'merge' ? '确认合并' : '确认改名'}</Button>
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
      <DialogContent className="portal-page__dialog-content" size="sm" scene="crisp" closeLabel="取消">
        <form onSubmit={submit} className="portal-page__confirm portal-page__form" noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{rotate ? '重新生成分享链接？' : '删除／撤销分享链接？'}</DialogTitle>
            <DialogDescription>
              {rotate
                ? `将为「${displayCustomerName(link?.customerName)}」生成一条新的专属分享链接。`
                : `撤销后，「${displayCustomerName(link?.customerName)}」当前的分享链接将立即失效。`}
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="portal-page__dialog-body">
          {link && (
            <div className="portal-page__confirm-target" data-kind={confirm?.kind}>
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>{displayCustomerName(link.customerName)}</strong>
                <span>
                  链接末 4 位 <code className="ui-mono">{link.tokenHint}</code>
                </span>
              </div>
            </div>
          )}

          <ul className="portal-page__confirm-points">
            {rotate ? (
              <>
                <li>旧链接将立即停止生效，此前持有旧链接的人无法再打开清单。</li>
                <li>新链接生成后可随时在列表中查看完整网址与一键复制。</li>
                <li>该客户名下的既有需求与购买记录不会受影响。</li>
                {extendsExpiry && <li>原有效期已过，新链接的有效期将顺延为 30 天。</li>}
              </>
            ) : (
              <>
                <li>此链接将立即失效，客户无法再通过原网址访问清单。</li>
                <li>该客户名下的既有任务与现场购买记录不会被删除。</li>
                {!confirm?.isOrphan && <li>需要时可随时重新为该客户生成新链接。</li>}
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
              取消
            </Button>
            <Button
              type="submit"
              variant={rotate ? 'primary' : 'danger'}
              size="md"
              scene="crisp"
              loading={busy}
              disabled={busy}
            >
              {rotate ? '重新生成链接' : '撤销链接'}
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
    const noticeError = payload.noticeOverride && validateNoticeInput(payload.noticeOverride);
    if (noticeError) return setError(noticeError);
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      const attempt = getAttempt(JSON.stringify([link.linkId, link.revision, payload, rules.expiry, rules.customExpiry,
        context.eventSettings.defaultExpiryDays]), () => ruleExpiry(rules, context, link));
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
      if (!baseChanged && !controlsChanged && !chatChanged) { setError('设置没有变化。'); return; }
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
        if (!controller.signal.aborted) onSaved(updated, '部分旧版权限未能确认，请重新打开设置核对。' + errorMessage(cause, ''));
        return;
      }
      if (!controller.signal.aborted) onSaved(updated);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setConflict(true);
        context.onRefresh();
      }
      setError(errorMessage(cause, '暂时无法更新链接设置，请稍后重试。'));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  return <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel="关闭链接设置">
      <form className="portal-page__form" onSubmit={submit} noValidate>
        <DialogHeader className="portal-page__dialog-header"><DialogTitle>调整链接设置</DialogTitle>
          <DialogDescription>{displayCustomerName(link.customerName)} · 链接末 4 位 {link.tokenHint}</DialogDescription>
        </DialogHeader>
        <DialogBody className="portal-page__dialog-body">
          {stale && <div className="portal-page__error portal-page__error-row" role="alert"><span>链接状态已变化，请核对最新设置。</span>
            {latest && latest.status !== 'revoked' && <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy}
              onClick={() => latest.revision !== link.revision ? onReload(latest) : context.onRefresh()}>载入最新设置</Button>}
          </div>}
          <LinkRuleEditor context={context} rules={rules} setRules={setRules} link={link} scopeKind="existing_customer"
            busy={busy || stale} uploads={uploads} onUploadingChange={setUploading} onPresetBusyChange={setPresetBusy} />
          {error && <p className="portal-page__error" role="alert">{error}</p>}
        </DialogBody>
        <DialogFooter className="portal-page__dialog-footer">
          <Button type="button" variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" size="md" scene="crisp" loading={saving} disabled={busy || stale}>保存设置</Button>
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
    const built = buildIntakeSubmitPayload(rules, context);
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
      setError(errorMessage(cause, '暂时无法更新公开招单母链接，请稍后重试。'));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }}>
      <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel="关闭公开招单母链接编辑">
        <form className="portal-page__form" onSubmit={submit} noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>编辑公开招单母链接</DialogTitle>
            <DialogDescription>
              {link.label || `公开招单入口 #${link.tokenHint}`} · 当前已领取 {link.claimCount} 位
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            {stale && (
              <div className="portal-page__error portal-page__error-row" role="alert">
                <span>公开招单母链接状态已变化，请核对最新设置。</span>
                {latest && latest.status !== 'revoked' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    scene="crisp"
                    disabled={busy}
                    onClick={() => (latest.revision !== link.revision ? onReload(latest) : context.onRefresh())}
                  >
                    载入最新设置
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
            <Button type="button" variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>取消</Button>
            <Button type="submit" variant="primary" size="md" scene="crisp" loading={saving} disabled={busy || stale}>保存修改</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
