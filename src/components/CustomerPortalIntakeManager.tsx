import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Link2,
  Lock,
  Pencil,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  type CustomerPortalAccessMode,
  type CustomerPortalChatPermission,
  type CustomerPortalChatRoomOption,
  type CustomerPortalEventSettings,
  type CustomerPortalFieldPolicy,
  type CustomerPortalNoticeInput,
  type CustomerPortalProfile,
  type CustomerPortalTypedIntakeLinkSummary,
  summarizePortalChatPermissions,
  summarizePortalFieldPolicy,
} from '../lib/customer-portal.ts';
import {
  buildCustomerPortalIntakeUrl,
  createCustomerPortalIntakeLink,
  DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
  getIntakeQuotaProgress,
  revokeCustomerPortalIntakeLink,
  revokeIntakeSpawnedPortalLinks,
  summarizeIntakeVerification,
  updateCustomerPortalIntakeLink,
  validateIntakeDefaultsInput,
  VISIT_LIMIT_PRESETS,
  type CustomerPortalIntakeChildExpiryMode,
  type CustomerPortalIntakeDefaults,
  type CustomerPortalIntakeLinkPayloadInput,
  type CustomerPortalIntakeVerificationMode,
} from '../lib/customer-portal-intake.ts';
import { operationId } from '../lib/id.ts';
import type { EventPriorityMode } from '../domain/priority.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  SegmentedControl,
  SegmentedControlItem,
} from '../ui/index.ts';

const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatTimestamp(iso: string | null): string {
  if (!iso) return '未设置';
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : `${dateTimeFormat.format(new Date(parsed))} JST`;
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromDatetimeLocalValue(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/* --------------------------------------------------------------------------
   Reusable Intake Defaults Editor (used in Event Settings, Profiles & Modal)
   -------------------------------------------------------------------------- */

export type IntakeDefaultsEditorProps = {
  value: CustomerPortalIntakeDefaults;
  onChange: (next: CustomerPortalIntakeDefaults) => void;
  disabled?: boolean;
  compact?: boolean;
};

export function IntakeDefaultsEditor({
  value,
  onChange,
  disabled = false,
  compact = false,
}: IntakeDefaultsEditorProps) {
  const idPrefix = useId();
  const [showAdvancedVisits, setShowAdvancedVisits] = useState(value.maxVisits > 0);
  const [showAdvancedQa, setShowAdvancedQa] = useState(value.verificationMode === 'qa');
  const [showPasscode, setShowPasscode] = useState(false);

  const answers = value.answers.length > 0 ? value.answers : [''];

  function update(patch: Partial<CustomerPortalIntakeDefaults>) {
    onChange({ ...value, ...patch });
  }

  function setVerificationMode(mode: CustomerPortalIntakeVerificationMode) {
    if (mode === 'qa') {
      setShowAdvancedQa(true);
      update({
        verificationMode: 'qa',
        passcode: '',
        answers: value.answers.length > 0 ? value.answers : [''],
      });
    } else if (mode === 'passcode') {
      update({
        verificationMode: 'passcode',
        verificationQuestion: '',
        answers: [],
      });
    } else {
      update({
        verificationMode: 'none',
        verificationQuestion: '',
        passcode: '',
        answers: [],
      });
    }
  }

  function updateAnswer(index: number, text: string) {
    const next = [...answers];
    next[index] = text;
    update({ answers: next });
  }

  function addAnswer() {
    if (answers.length >= 20) return;
    update({ answers: [...answers, ''] });
  }

  function removeAnswer(index: number) {
    if (answers.length <= 1) {
      update({ answers: [''] });
      return;
    }
    update({ answers: answers.filter((_, idx) => idx !== index) });
  }

  return (
    <div className={compact ? 'portal-intake-fields portal-intake-fields--compact' : 'portal-intake-fields'}>
      {/* Standard Quota: Max Claims */}
      <div className="portal-intake-field">
        <label className="portal-intake-label" htmlFor={`${idPrefix}-max-claims`}>
          <Users size={14} aria-hidden="true" />
          <span>可加入客户人数上限</span>
          <span className="portal-intake-hint-inline">0 表示不设上限</span>
        </label>
        <div className="portal-intake-number-row">
          <input
            id={`${idPrefix}-max-claims`}
            type="number"
            min={0}
            max={10000}
            step={1}
            disabled={disabled}
            className="portal-intake-input portal-intake-input--num"
            value={value.maxClaims}
            onChange={e => {
              const raw = e.target.value === '' ? 0 : Math.max(0, Math.min(10000, Math.floor(Number(e.target.value) || 0)));
              update({ maxClaims: raw });
            }}
          />
          <div className="portal-intake-presets">
            {[0, 10, 30, 50, 100].map(preset => (
              <button
                key={preset}
                type="button"
                disabled={disabled}
                className={`portal-intake-preset-chip ${value.maxClaims === preset ? 'is-active' : ''}`}
                onClick={() => update({ maxClaims: preset })}
              >
                {preset === 0 ? '不上限' : `${preset} 人`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Verification Gate: Passcode + Advanced Q&A */}
      <div className="portal-intake-field">
        <div className="portal-intake-label-row">
          <span className="portal-intake-label">
            <KeyRound size={14} aria-hidden="true" />
            <span>领取验证（Passcode）</span>
          </span>
          <button
            type="button"
            disabled={disabled}
            className="portal-intake-link-toggle"
            onClick={() => {
              const next = !showAdvancedQa;
              setShowAdvancedQa(next);
              if (next && value.verificationMode !== 'qa') {
                setVerificationMode('qa');
              }
            }}
          >
            {showAdvancedQa ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            <span>高级设置：安全问答认证</span>
          </button>
        </div>

        <SegmentedControl
          value={value.verificationMode}
          onValueChange={next => {
            if (next === 'none' || next === 'passcode' || next === 'qa') {
              setVerificationMode(next);
            }
          }}
          disabled={disabled}
          size="sm"
        >
          <SegmentedControlItem value="none">无需验证</SegmentedControlItem>
          <SegmentedControlItem value="passcode">口令（Passcode）</SegmentedControlItem>
          {(showAdvancedQa || value.verificationMode === 'qa') && (
            <SegmentedControlItem value="qa">安全问答（复数答案）</SegmentedControlItem>
          )}
        </SegmentedControl>

        {value.verificationMode === 'passcode' && (
          <div className="portal-intake-subbox">
            <label className="portal-intake-sublabel" htmlFor={`${idPrefix}-passcode`}>
              口令内容（1–80 字符，保存到设定档后可一键套用）
            </label>
            <div className="portal-intake-secret-row">
              <input
                id={`${idPrefix}-passcode`}
                type={showPasscode ? 'text' : 'password'}
                maxLength={80}
                disabled={disabled}
                placeholder="例如：M3秋群专用2026"
                className="portal-intake-input"
                value={value.passcode}
                onChange={e => update({ passcode: e.target.value })}
              />
              <button
                type="button"
                className="portal-intake-icon-btn"
                aria-label={showPasscode ? '隐藏口令' : '显示口令'}
                onClick={() => setShowPasscode(v => !v)}
              >
                {showPasscode ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>
        )}

        {value.verificationMode === 'qa' && (
          <div className="portal-intake-subbox">
            <label className="portal-intake-sublabel" htmlFor={`${idPrefix}-qa-question`}>
              <HelpCircle size={13} aria-hidden="true" /> 安全问题（将在公开招单页面展示给客户）
            </label>
            <input
              id={`${idPrefix}-qa-question`}
              type="text"
              maxLength={300}
              disabled={disabled}
              placeholder="例如：本次跑摊群的群主昵称是什么？"
              className="portal-intake-input"
              value={value.verificationQuestion}
              onChange={e => update({ verificationQuestion: e.target.value })}
            />
            <div className="portal-intake-answers">
              <div className="portal-intake-label-row">
                <span className="portal-intake-sublabel">可接受的正确答案（命中任一即通过，不区分大小写与首尾空格）</span>
                <button
                  type="button"
                  disabled={disabled || answers.length >= 20}
                  className="portal-intake-link-toggle"
                  onClick={addAnswer}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>追加答案（{answers.length}/20）</span>
                </button>
              </div>
              <div className="portal-intake-answer-list">
                {answers.map((ans, index) => (
                  <div key={index} className="portal-intake-answer-row">
                    <span className="portal-intake-answer-idx">{index + 1}</span>
                    <input
                      type="text"
                      maxLength={120}
                      disabled={disabled}
                      placeholder={`正确答案 ${index + 1}`}
                      className="portal-intake-input"
                      value={ans}
                      onChange={e => updateAnswer(index, e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={disabled || answers.length <= 1}
                      className="portal-intake-icon-btn"
                      aria-label={`移除答案 ${index + 1}`}
                      onClick={() => removeAnswer(index)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Advanced Setting: Max Visits */}
      <div className="portal-intake-advanced">
        <button
          type="button"
          className="portal-intake-advanced-trigger"
          aria-expanded={showAdvancedVisits}
          onClick={() => setShowAdvancedVisits(v => !v)}
        >
          {showAdvancedVisits ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>高级设置：访问人数上限</span>
          <span className="portal-intake-advanced-summary">
            {value.maxVisits > 0 ? `上限 ${value.maxVisits} 次` : '默认不上限（0）'}
          </span>
        </button>

        {showAdvancedVisits && (
          <div className="portal-intake-advanced-body">
            <label className="portal-intake-sublabel" htmlFor={`${idPrefix}-max-visits`}>
              同一浏览器重复刷新不会重复扣减；建议按预期客户数的 3–5 倍设置（如 300 次），0 表示不设上限。
            </label>
            <div className="portal-intake-number-row">
              <input
                id={`${idPrefix}-max-visits`}
                type="number"
                min={0}
                max={1000000}
                step={1}
                disabled={disabled}
                className="portal-intake-input portal-intake-input--num"
                value={value.maxVisits}
                onChange={e => {
                  const raw = e.target.value === '' ? 0 : Math.max(0, Math.min(1000000, Math.floor(Number(e.target.value) || 0)));
                  update({ maxVisits: raw });
                }}
              />
              <div className="portal-intake-presets">
                {VISIT_LIMIT_PRESETS.map(preset => (
                  <button
                    key={preset.value}
                    type="button"
                    disabled={disabled}
                    className={`portal-intake-preset-chip ${value.maxVisits === preset.value ? 'is-active' : ''}`}
                    onClick={() => update({ maxVisits: preset.value })}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
   Public Intake Mother Links Section + Create/Edit/Revoke/Bulk-Revoke Modals
   -------------------------------------------------------------------------- */

export type CustomerPortalIntakeManagerProps = {
  scope: TaskManagementScope;
  eventPriorityMode: EventPriorityMode;
  eventStatus: string;
  eventSettings: CustomerPortalEventSettings;
  profiles: readonly CustomerPortalProfile[];
  chatRooms: readonly CustomerPortalChatRoomOption[];
  intakeLinks: readonly CustomerPortalTypedIntakeLinkSummary[];
  onChanged: (banner?: { tone: 'ok' | 'warn'; text: string }) => void;
};

type IntakeEditorState = {
  mode: 'create' | 'edit';
  editingLink?: CustomerPortalTypedIntakeLinkSummary;
  label: string;
  expiresAtLocal: string;
  intakeDefaults: CustomerPortalIntakeDefaults;
  accessMode: CustomerPortalAccessMode;
  childExpiryMode: CustomerPortalIntakeChildExpiryMode;
  childExpiryDays: number;
  overrideRules: boolean;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeInput;
  chatPermissionsOverride: boolean;
  chatPermissions: Record<string, CustomerPortalChatPermission>;
};

function buildInitialEditorState(
  eventSettings: CustomerPortalEventSettings,
  chatRooms: readonly CustomerPortalChatRoomOption[],
  editing?: CustomerPortalTypedIntakeLinkSummary,
): IntakeEditorState {
  const defaultGrants: Record<string, CustomerPortalChatPermission> = {};
  for (const room of chatRooms) defaultGrants[room.id] = 'none';
  if (editing) {
    for (const g of editing.chatPermissionsOverride ? editing.chatPermissions : editing.effectiveChatPermissions) {
      defaultGrants[g.roomId] = g.permission;
    }
    const hasCustomRules = Boolean(
      editing.fieldPolicyOverride
      || editing.noticeOverride
      || editing.allowRealtimeImportOverride !== null
      || editing.cutoffLocked !== eventSettings.cutoffLocked
      || editing.chatPermissionsOverride,
    );
    return {
      mode: 'edit',
      editingLink: editing,
      label: editing.label,
      expiresAtLocal: toDatetimeLocalValue(editing.expiresAt),
      intakeDefaults: {
        maxClaims: editing.maxClaims,
        maxVisits: editing.maxVisits,
        verificationMode: editing.verificationMode,
        verificationQuestion: editing.verificationQuestion,
        passcode: editing.passcode,
        answers: editing.answers.length > 0 ? [...editing.answers] : [],
      },
      accessMode: editing.accessMode,
      childExpiryMode: editing.childExpiryMode,
      childExpiryDays: editing.childExpiryDays ?? eventSettings.defaultExpiryDays ?? 30,
      overrideRules: hasCustomRules,
      allowRealtimeImport: editing.allowRealtimeImportOverride ?? eventSettings.allowRealtimeImport,
      cutoffLocked: editing.cutoffLocked,
      fieldPolicy: editing.fieldPolicyOverride ?? editing.effectiveFieldPolicy,
      notice: editing.noticeOverride ?? {
        enabled: Boolean(editing.effectiveNotice),
        title: editing.effectiveNotice?.title ?? '',
        body: editing.effectiveNotice?.body ?? '',
        images: [...(editing.effectiveNotice?.images ?? [])],
      },
      chatPermissionsOverride: editing.chatPermissionsOverride,
      chatPermissions: defaultGrants,
    };
  }
  for (const g of eventSettings.defaultChatPermissions ?? []) {
    defaultGrants[g.roomId] = g.permission;
  }
  const defs = eventSettings.intakeDefaults ?? DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS;
  return {
    mode: 'create',
    label: '',
    expiresAtLocal: '',
    intakeDefaults: {
      maxClaims: defs.maxClaims,
      maxVisits: defs.maxVisits,
      verificationMode: defs.verificationMode,
      verificationQuestion: defs.verificationQuestion,
      passcode: defs.passcode,
      answers: [...defs.answers],
    },
    accessMode: eventSettings.configured ? eventSettings.defaultAccessMode : 'editable',
    childExpiryMode: 'inherit',
    childExpiryDays: eventSettings.defaultExpiryDays ?? 30,
    overrideRules: false,
    allowRealtimeImport: eventSettings.allowRealtimeImport,
    cutoffLocked: eventSettings.cutoffLocked,
    fieldPolicy: { ...eventSettings.fieldPolicy },
    notice: {
      enabled: eventSettings.notice.enabled,
      title: eventSettings.notice.title,
      body: eventSettings.notice.body,
      images: [...eventSettings.notice.images],
    },
    chatPermissionsOverride: false,
    chatPermissions: defaultGrants,
  };
}

function intakeStatusMeta(status: CustomerPortalTypedIntakeLinkSummary['status']): { label: string; tone: string } {
  switch (status) {
    case 'active': return { label: '招单进行中', tone: 'ok' };
    case 'full': return { label: '已达名额上限', tone: 'warn' };
    case 'visit_limit_reached': return { label: '已达访问上限', tone: 'warn' };
    case 'expired': return { label: '已过期', tone: 'muted' };
    case 'revoked': return { label: '已停用', tone: 'danger' };
  }
}

export function CustomerPortalIntakeManager({
  scope,
  eventPriorityMode,
  eventStatus,
  eventSettings,
  profiles,
  chatRooms,
  intakeLinks,
  onChanged,
}: CustomerPortalIntakeManagerProps) {
  const [editor, setEditor] = useState<IntakeEditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [bulkRevokeTarget, setBulkRevokeTarget] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [bulkConfirmChecked, setBulkConfirmChecked] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [showRevoked, setShowRevoked] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const attemptRef = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => () => { requestRef.current?.abort(); }, []);

  const eventClosed = eventStatus === 'closed' || eventStatus === 'archived';
  const activeLinks = intakeLinks.filter(l => l.status !== 'revoked');
  const revokedLinks = intakeLinks.filter(l => l.status === 'revoked');
  const visibleLinks = showRevoked ? intakeLinks : activeLinks;
  const reachedLimitLinks = activeLinks.filter(l => l.status === 'full' || l.status === 'visit_limit_reached');

  async function copyUrl(link: CustomerPortalTypedIntakeLinkSummary) {
    if (!link.token) return;
    try {
      const url = buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, link.token);
      await navigator.clipboard.writeText(url);
      setCopiedId(link.intakeId);
      window.setTimeout(() => setCopiedId(prev => (prev === link.intakeId ? null : prev)), 2200);
    } catch {
      // Fallback: ignore clipboard error silently
    }
  }

  function applyProfileToEditor(profileId: string) {
    if (!editor) return;
    const profile = profiles.find(p => p.profileId === profileId);
    if (!profile) return;
    const defs = profile.intakeDefaults ?? DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS;
    const nextGrants: Record<string, CustomerPortalChatPermission> = {};
    for (const room of chatRooms) nextGrants[room.id] = 'none';
    for (const g of profile.defaultChatPermissions ?? []) nextGrants[g.roomId] = g.permission;
    setEditor({
      ...editor,
      accessMode: profile.accessMode,
      childExpiryMode: profile.defaultExpiryDays == null ? 'never' : 'days',
      childExpiryDays: profile.defaultExpiryDays ?? 30,
      intakeDefaults: {
        maxClaims: defs.maxClaims,
        maxVisits: defs.maxVisits,
        verificationMode: defs.verificationMode,
        verificationQuestion: defs.verificationQuestion,
        passcode: defs.passcode,
        answers: [...defs.answers],
      },
      overrideRules: true,
      allowRealtimeImport: profile.allowRealtimeImport,
      cutoffLocked: profile.cutoffLocked,
      fieldPolicy: { ...profile.fieldPolicy },
      notice: {
        enabled: profile.notice.enabled,
        title: profile.notice.title,
        body: profile.notice.body,
        images: [...profile.notice.images],
      },
      chatPermissionsOverride: true,
      chatPermissions: nextGrants,
    });
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!editor || saving) return;
    const checked = validateIntakeDefaultsInput(editor.intakeDefaults);
    if (!checked.ok) {
      setEditorError(checked.error);
      return;
    }
    const expiresAt = fromDatetimeLocalValue(editor.expiresAtLocal);
    if (editor.expiresAtLocal.trim() && !expiresAt) {
      setEditorError('请填写有效的过期时间。');
      return;
    }
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
      setEditorError('母链接过期时间须晚于当前时间。');
      return;
    }
    const payload: CustomerPortalIntakeLinkPayloadInput = {
      label: editor.label.trim(),
      expiresAt,
      maxClaims: checked.value.maxClaims,
      maxVisits: checked.value.maxVisits,
      verificationMode: checked.value.verificationMode,
      verificationQuestion: checked.value.verificationQuestion,
      passcode: checked.value.passcode,
      answers: checked.value.answers,
      accessMode: editor.accessMode,
      childExpiryMode: editor.childExpiryMode,
      childExpiryDays: editor.childExpiryMode === 'days' ? editor.childExpiryDays : null,
      allowRealtimeImportOverride: editor.overrideRules ? editor.allowRealtimeImport : null,
      cutoffLocked: editor.overrideRules ? editor.cutoffLocked : false,
      fieldPolicyOverride: editor.overrideRules ? editor.fieldPolicy : null,
      noticeOverride: editor.overrideRules ? editor.notice : null,
      chatPermissionsOverride: editor.overrideRules && editor.chatPermissionsOverride,
      chatPermissions: editor.overrideRules && editor.chatPermissionsOverride
        ? Object.entries(editor.chatPermissions).map(([roomId, permission]) => ({ roomId, permission }))
        : [],
    };
    const key = JSON.stringify([editor.mode, editor.editingLink?.intakeId ?? null, editor.editingLink?.revision ?? 0, payload]);
    if (attemptRef.current?.key !== key) attemptRef.current = { key, id: operationId() };
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setSaving(true);
    setEditorError('');
    try {
      if (editor.mode === 'create') {
        await createCustomerPortalIntakeLink(scope, payload, attemptRef.current.id, controller.signal);
        attemptRef.current = null;
        setEditor(null);
        onChanged({ tone: 'ok', text: '已生成公开招单母链接。外部客户填写名称后将自动派生独立专属子链接。' });
      } else if (editor.editingLink) {
        await updateCustomerPortalIntakeLink(
          scope,
          { intakeId: editor.editingLink.intakeId, expectedRevision: editor.editingLink.revision, payload },
          attemptRef.current.id,
          controller.signal,
        );
        attemptRef.current = null;
        setEditor(null);
        onChanged({ tone: 'ok', text: '已更新公开招单母链接设置。' });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setEditorError(cause instanceof Error ? cause.message : '保存公开招单母链接失败，请重试。');
      }
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function handleConfirmRevoke() {
    if (!revokeTarget || actionBusy) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setActionBusy(true);
    setActionError('');
    try {
      await revokeCustomerPortalIntakeLink(
        scope,
        { intakeId: revokeTarget.intakeId, expectedRevision: revokeTarget.revision },
        operationId(),
        controller.signal,
      );
      setRevokeTarget(null);
      onChanged({ tone: 'ok', text: '已停用该公开招单母链接；此前已派生的客户专属子链接不受影响。' });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setActionError(cause instanceof Error ? cause.message : '停用失败，请重试。');
      }
    } finally {
      if (!controller.signal.aborted) setActionBusy(false);
    }
  }

  async function handleConfirmBulkRevoke() {
    if (!bulkRevokeTarget || actionBusy || !bulkConfirmChecked) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setActionBusy(true);
    setActionError('');
    try {
      const res = await revokeIntakeSpawnedPortalLinks(scope, bulkRevokeTarget.intakeId, operationId(), controller.signal);
      setBulkRevokeTarget(null);
      setBulkConfirmChecked(false);
      onChanged({
        tone: 'warn',
        text: `已紧急撤销该母链接派生的 ${res.revokedCount} 条生效子链接${res.affectedRecordedCount > 0 ? `（其中 ${res.affectedRecordedCount} 条名下已有购买记录，账目已保留）` : ''}。`,
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setActionError(cause instanceof Error ? cause.message : '批量撤销派生子链接失败，请重试。');
      }
    } finally {
      if (!controller.signal.aborted) setActionBusy(false);
    }
  }

  return (
    <section className="portal-intake-section" aria-label="公开招单母链接管理">
      <div className="portal-intake-section__head">
        <div>
          <h3 className="portal-intake-section__title">公开招单母链接（免预填客户名）</h3>
          <p className="portal-intake-section__desc">
            发到群里或公开帖即可招单：每位外部客户自填昵称后原子派生 64 位独立专属子链接，零跨客户泄露；母链接满额、到期或停用均不影响既有子链接。
          </p>
        </div>
        <div className="portal-intake-section__actions">
          {revokedLinks.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setShowRevoked(v => !v)}>
              {showRevoked ? '隐藏已停用' : `查看已停用（${revokedLinks.length}）`}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={eventClosed}
            onClick={() => {
              attemptRef.current = null;
              setEditorError('');
              setEditor(buildInitialEditorState(eventSettings, chatRooms));
            }}
          >
            <Plus size={15} aria-hidden="true" />
            <span>新建公开母链接</span>
          </Button>
        </div>
      </div>

      {reachedLimitLinks.length > 0 && (
        <div className="portal-intake-limit-banner" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>
            当前有 <strong>{reachedLimitLinks.length}</strong> 条公开招单母链接已达人数或访问上限，将停止接受新客户领取（既有子链接及 6 位找回码不受影响）。如需继续招单，可点击编辑调高上限。
          </span>
        </div>
      )}

      {visibleLinks.length === 0 ? (
        <div className="portal-intake-empty">
          <Link2 size={22} aria-hidden="true" />
          <p>尚无公开招单母链接。点击右上角「新建公开母链接」，即可生成免预填客户名的群发招单入口。</p>
        </div>
      ) : (
        <div className="portal-intake-card-grid">
          {visibleLinks.map(link => {
            const meta = intakeStatusMeta(link.status);
            const progress = getIntakeQuotaProgress(link.claimCount, link.maxClaims);
            const url = link.token ? buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, link.token) : null;
            return (
              <article key={link.intakeId} className={`portal-intake-card portal-intake-card--${meta.tone}`}>
                <header className="portal-intake-card__head">
                  <div className="portal-intake-card__title-group">
                    <span className={`portal-intake-badge portal-intake-badge--${meta.tone}`}>{meta.label}</span>
                    <h4 className="portal-intake-card__title">{link.label || `公开招单入口 #${link.tokenHint}`}</h4>
                  </div>
                  <div className="portal-intake-card__tools">
                    {url && (
                      <>
                        <Button variant="secondary" size="sm" onClick={() => copyUrl(link)}>
                          {copiedId === link.intakeId ? <Check size={14} /> : <Copy size={14} />}
                          <span>{copiedId === link.intakeId ? '已复制' : '复制母链接'}</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
                          aria-label="在新标签页预览公开招单页"
                        >
                          <ExternalLink size={14} />
                        </Button>
                      </>
                    )}
                    {link.status !== 'revoked' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          attemptRef.current = null;
                          setEditorError('');
                          setEditor(buildInitialEditorState(eventSettings, chatRooms, link));
                        }}
                      >
                        <Pencil size={14} />
                        <span>编辑</span>
                      </Button>
                    )}
                  </div>
                </header>

                {/* Visual Quota Progress Bar */}
                <div className="portal-intake-progress-block">
                  <div className="portal-intake-progress-meta">
                    <span className="portal-intake-progress-label">
                      <Users size={13} aria-hidden="true" />
                      {progress.unlimited
                        ? `已领取 ${link.claimCount} 位客户（不限上限）`
                        : `已领取 ${link.claimCount} / ${link.maxClaims} 位客户（${progress.percent}%）`}
                    </span>
                    <span className="portal-intake-progress-sub">
                      生效子链接 {link.activeSpawnedCount} · 独立访问 {link.visitCount}{link.maxVisits > 0 ? ` / ${link.maxVisits}` : ''}
                    </span>
                  </div>
                  {!progress.unlimited && (
                    <div
                      className="portal-intake-progress-track"
                      role="progressbar"
                      aria-valuenow={link.claimCount}
                      aria-valuemin={0}
                      aria-valuemax={link.maxClaims}
                    >
                      <div
                        className={`portal-intake-progress-fill portal-intake-progress-fill--${progress.tone}`}
                        style={{ width: `${progress.percent}%` }}
                      />
                    </div>
                  )}
                  {progress.tone === 'full' && (
                    <p className="portal-intake-progress-alert">
                      <AlertTriangle size={13} aria-hidden="true" /> 已达可加入客户人数上限，新客户无法继续领取。
                    </p>
                  )}
                  {link.status === 'visit_limit_reached' && (
                    <p className="portal-intake-progress-alert">
                      <AlertTriangle size={13} aria-hidden="true" /> 已达高级设置的访问人数上限（{link.visitCount}/{link.maxVisits}）。
                    </p>
                  )}
                </div>

                {/* Rule & Verification Summary Pills */}
                <div className="portal-intake-meta-row">
                  <span className="portal-intake-chip">
                    <KeyRound size={12} aria-hidden="true" />
                    {summarizeIntakeVerification({ verificationMode: link.verificationMode, answers: link.answers })}
                  </span>
                  <span className="portal-intake-chip">
                    {link.accessMode === 'editable' ? '子链接可自助编辑' : '子链接只读'}
                  </span>
                  <span className="portal-intake-chip">
                    {link.expiresAt ? `母链接截止 ${formatTimestamp(link.expiresAt)}` : '母链接长期有效'}
                  </span>
                  <span className="portal-intake-chip">
                    {link.fieldPolicyOverride ? '自定义字段规则' : '继承活动默认规则'}
                  </span>
                  {link.effectiveChatPermissions.length > 0 && (
                    <span className="portal-intake-chip">
                      聊天授权：{summarizePortalChatPermissions(link.effectiveChatPermissions, chatRooms)}
                    </span>
                  )}
                </div>

                {/* Footer Danger Controls */}
                <footer className="portal-intake-card__foot">
                  <span className="portal-intake-card__stamp">
                    {link.lastClaimedAt ? `最近领取：${formatTimestamp(link.lastClaimedAt)}` : `创建于 ${formatTimestamp(link.createdAt)}`}
                  </span>
                  <div className="portal-intake-card__danger-actions">
                    {link.activeSpawnedCount > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="portal-intake-danger-btn"
                        onClick={() => {
                          setActionError('');
                          setBulkConfirmChecked(false);
                          setBulkRevokeTarget(link);
                        }}
                      >
                        <ShieldAlert size={14} aria-hidden="true" />
                        <span>一键撤销全部派生子链接（{link.activeSpawnedCount}）</span>
                      </Button>
                    )}
                    {link.status !== 'revoked' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setActionError('');
                          setRevokeTarget(link);
                        }}
                      >
                        <Lock size={14} aria-hidden="true" />
                        <span>停用母链接</span>
                      </Button>
                    )}
                  </div>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      {/* Create / Edit Mother Link Dialog */}
      <Dialog open={editor !== null} onOpenChange={open => { if (!open && !saving) setEditor(null); }}>
        <DialogContent size="lg">
          <form className="portal-page__form" onSubmit={handleSave}>
            <DialogHeader>
              <DialogTitle>{editor?.mode === 'edit' ? '编辑公开招单母链接' : '新建公开招单母链接'}</DialogTitle>
              <DialogDescription>
                默认完整继承本活动的五档优先级、字段规则、首次告知与聊天室授权；也可快速套用已保存的设定档。
              </DialogDescription>
            </DialogHeader>
            {editor && (
              <DialogBody className="portal-page__dialog-body portal-intake-dialog-body">
                {profiles.length > 0 && (
                  <div className="portal-intake-profile-strip">
                    <span>快速套用设定档：</span>
                    <select
                      className="portal-intake-select"
                      defaultValue=""
                      onChange={e => { if (e.target.value) applyProfileToEditor(e.target.value); }}
                    >
                      <option value="">选择设定档自动填入人数上限、口令与规则…</option>
                      {profiles.map(p => (
                        <option key={p.profileId} value={p.profileId}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="portal-intake-field-grid">
                  <div className="portal-intake-field">
                    <label className="portal-intake-label" htmlFor="intake-label-input">母链接备注名称（选填）</label>
                    <input
                      id="intake-label-input"
                      type="text"
                      maxLength={120}
                      placeholder="例如：Twitter 公开招单 / 親友群专用"
                      className="portal-intake-input"
                      value={editor.label}
                      onChange={e => setEditor({ ...editor, label: e.target.value })}
                    />
                  </div>
                  <div className="portal-intake-field">
                    <label className="portal-intake-label" htmlFor="intake-expires-input">母链接停止领取时间（选填）</label>
                    <input
                      id="intake-expires-input"
                      type="datetime-local"
                      className="portal-intake-input"
                      value={editor.expiresAtLocal}
                      onChange={e => setEditor({ ...editor, expiresAtLocal: e.target.value })}
                    />
                  </div>
                </div>

                <IntakeDefaultsEditor
                  value={editor.intakeDefaults}
                  onChange={next => setEditor({ ...editor, intakeDefaults: next })}
                  disabled={saving}
                />

                <div className="portal-intake-field-grid">
                  <div className="portal-intake-field">
                    <span className="portal-intake-label">派生子链接存取模式</span>
                    <SegmentedControl
                      value={editor.accessMode}
                      onValueChange={v => {
                        if (v === 'editable' || v === 'read_only') setEditor({ ...editor, accessMode: v });
                      }}
                      size="sm"
                    >
                      <SegmentedControlItem value="editable">允许客户自助编辑</SegmentedControlItem>
                      <SegmentedControlItem value="read_only">仅只读查看</SegmentedControlItem>
                    </SegmentedControl>
                  </div>
                  <div className="portal-intake-field">
                    <span className="portal-intake-label">派生子链接有效期</span>
                    <div className="portal-intake-number-row">
                      <SegmentedControl
                        value={editor.childExpiryMode}
                        onValueChange={v => {
                          if (v === 'inherit' || v === 'days' || v === 'never') setEditor({ ...editor, childExpiryMode: v });
                        }}
                        size="sm"
                      >
                        <SegmentedControlItem value="inherit">继承活动默认</SegmentedControlItem>
                        <SegmentedControlItem value="days">自定天数</SegmentedControlItem>
                        <SegmentedControlItem value="never">长期有效</SegmentedControlItem>
                      </SegmentedControl>
                      {editor.childExpiryMode === 'days' && (
                        <input
                          type="number"
                          min={1}
                          max={365}
                          className="portal-intake-input portal-intake-input--num"
                          value={editor.childExpiryDays}
                          onChange={e => setEditor({
                            ...editor,
                            childExpiryDays: Math.max(1, Math.min(365, Math.floor(Number(e.target.value) || 30))),
                          })}
                        />
                      )}
                    </div>
                  </div>
                </div>

                <div className="portal-intake-inherit-box">
                  <label className="portal-intake-checkbox">
                    <input
                      type="checkbox"
                      checked={!editor.overrideRules}
                      onChange={e => setEditor({ ...editor, overrideRules: !e.target.checked })}
                    />
                    <span>完整继承本活动默认规则（{summarizePortalFieldPolicy(eventSettings.fieldPolicy, eventPriorityMode)}）</span>
                  </label>
                  {editor.overrideRules && (
                    <div className="portal-intake-override-grid">
                      <label className="portal-intake-checkbox">
                        <input
                          type="checkbox"
                          checked={editor.allowRealtimeImport}
                          onChange={e => setEditor({ ...editor, allowRealtimeImport: e.target.checked })}
                        />
                        <span>活动进行中允许实时直通改单</span>
                      </label>
                      <label className="portal-intake-checkbox">
                        <input
                          type="checkbox"
                          checked={editor.cutoffLocked}
                          onChange={e => setEditor({ ...editor, cutoffLocked: e.target.checked })}
                        />
                        <span>新派生子链接默认开启截单锁定</span>
                      </label>
                      {chatRooms.length > 0 && (
                        <div className="portal-intake-chat-override">
                          <label className="portal-intake-checkbox">
                            <input
                              type="checkbox"
                              checked={editor.chatPermissionsOverride}
                              onChange={e => setEditor({ ...editor, chatPermissionsOverride: e.target.checked })}
                            />
                            <span>为此母链接单独覆写现场聊天室授权</span>
                          </label>
                          {editor.chatPermissionsOverride && (
                            <div className="portal-intake-chat-list">
                              {chatRooms.map(room => (
                                <div key={room.id} className="portal-intake-chat-row">
                                  <span>{room.label}</span>
                                  <select
                                    className="portal-intake-select portal-intake-select--sm"
                                    value={editor.chatPermissions[room.id] ?? 'none'}
                                    onChange={e => setEditor({
                                      ...editor,
                                      chatPermissions: {
                                        ...editor.chatPermissions,
                                        [room.id]: e.target.value as CustomerPortalChatPermission,
                                      },
                                    })}
                                  >
                                    <option value="none">禁止访问</option>
                                    <option value="read">仅查看</option>
                                    <option value="write">查看并发言</option>
                                  </select>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {editorError && (
                  <p className="portal-intake-error" role="alert">
                    <AlertTriangle size={14} aria-hidden="true" /> {editorError}
                  </p>
                )}
              </DialogBody>
            )}
            <DialogFooter>
              <Button variant="ghost" type="button" disabled={saving} onClick={() => setEditor(null)}>取消</Button>
              <Button variant="primary" type="submit" disabled={saving}>
                {saving ? '正在保存…' : editor?.mode === 'edit' ? '保存修改' : '生成公开母链接'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Revoke Mother Link Only Dialog */}
      <Dialog open={revokeTarget !== null} onOpenChange={open => { if (!open && !actionBusy) setRevokeTarget(null); }}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>停用此公开招单母链接？</DialogTitle>
            <DialogDescription>
              停用后，外部访客将无法再通过此入口领取新链接或自助找回；<strong>此前已派生的 {revokeTarget?.activeSpawnedCount ?? 0} 条客户专属子链接仍可继续正常使用</strong>。
            </DialogDescription>
          </DialogHeader>
          {actionError && (
            <DialogBody>
              <p className="portal-intake-error" role="alert">{actionError}</p>
            </DialogBody>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={actionBusy} onClick={() => setRevokeTarget(null)}>取消</Button>
            <Button variant="danger" disabled={actionBusy} onClick={handleConfirmRevoke}>
              {actionBusy ? '停用中…' : '确认停用母链接'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Emergency Bulk Revoke Spawned Child Links Dialog */}
      <Dialog open={bulkRevokeTarget !== null} onOpenChange={open => { if (!open && !actionBusy) setBulkRevokeTarget(null); }}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>紧急止血：一键撤销全部派生子链接</DialogTitle>
            <DialogDescription>
              此操作将立即撤销由「{bulkRevokeTarget?.label || `公开招单入口 #${bulkRevokeTarget?.tokenHint}`}」派生的全部{' '}
              <strong>{bulkRevokeTarget?.activeSpawnedCount ?? 0}</strong> 条生效客户子链接（管理端手动建立的普通单客链接不受影响）。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-intake-dialog-body">
            {(bulkRevokeTarget?.spawnedWithRecordedCount ?? 0) > 0 && (
              <div className="portal-intake-limit-banner" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>
                  注意：其中有 <strong>{bulkRevokeTarget?.spawnedWithRecordedCount}</strong> 位客户名下已有现场购买记录。撤销链接仅断开客户访问权限，不会删除既有任务与账目。
                </span>
              </div>
            )}
            <label className="portal-intake-checkbox">
              <input
                type="checkbox"
                checked={bulkConfirmChecked}
                onChange={e => setBulkConfirmChecked(e.target.checked)}
              />
              <span>我已确认：立即作废该母链接派生的全部生效子链接，且此操作不可撤销。</span>
            </label>
            {actionError && <p className="portal-intake-error" role="alert">{actionError}</p>}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" disabled={actionBusy} onClick={() => setBulkRevokeTarget(null)}>取消</Button>
            <Button variant="danger" disabled={actionBusy || !bulkConfirmChecked} onClick={handleConfirmBulkRevoke}>
              <Trash2 size={14} aria-hidden="true" />
              <span>{actionBusy ? '撤销中…' : '确认一键撤销全部子链接'}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
