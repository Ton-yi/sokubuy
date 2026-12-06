import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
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
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  type CustomerPortalChatRoomOption,
  type CustomerPortalTypedIntakeLinkSummary,
  summarizePortalChatPermissions,
  summarizePortalFieldPolicy,
} from '../lib/customer-portal.ts';
import { summarizePortalAiPolicyTags } from '../lib/portal-ai-policy-editor.ts';
import {
  buildCustomerPortalIntakeUrl,
  getIntakeQuotaProgress,
  revokeCustomerPortalIntakeLink,
  revokeIntakeSpawnedPortalLinks,
  summarizeIntakeVerification,
  type CustomerPortalIntakeChildExpiryMode,
  type CustomerPortalIntakeDefaults,
  type CustomerPortalIntakeVerificationMode,
} from '../lib/customer-portal-intake.ts';
import { formatFrostedDateTimeLabel } from '../lib/frosted-datetime-model.ts';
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

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '未设置';
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : `${dateTimeFormat.format(new Date(parsed))} JST`;
}

export type IntakeChildExpiryModeOption = CustomerPortalIntakeChildExpiryMode;

export function summarizeIntakeChildExpiry(
  mode: IntakeChildExpiryModeOption,
  days: number | null,
  _eventEndsAt?: string | null,
  offsetDays?: number,
  exactAt?: string | null,
  motherExpiresAt?: string | null,
): string {
  if (mode === 'follow_mother' || (mode === 'inherit' && (offsetDays ?? 0) !== 0)) {
    const offset = offsetDays ?? 0;
    if (motherExpiresAt === null && offset !== 0) return '子链接：长期有效（母链接长期有效）';
    if (offset < 0) return `子链接：母链接前 ${Math.abs(offset)} 天`;
    if (offset > 0) return `子链接：母链接后 ${offset} 天`;
    return '子链接：跟随母链接';
  }
  if (mode === 'custom') {
    if (exactAt) return `子链接：至 ${formatFrostedDateTimeLabel(exactAt)}`;
    if (days && days > 0) return `子链接：领取后 ${days} 天`;
    return '子链接：长期有效';
  }
  if (mode === 'until_event_end') return '子链接：直到活动结束';
  if (mode === 'days') return `子链接：${days ?? 30} 天`;
  if (mode === 'never') return '子链接：长期有效';
  return '子链接：跟随母链接';
}

export function describeUntilEventEndHint(
  eventEndsAt: string | null | undefined,
  nowMs: number = Date.now(),
): { tone: 'info' | 'warn'; text: string } {
  if (!eventEndsAt || Number.isNaN(Date.parse(eventEndsAt))) {
    return {
      tone: 'info',
      text: '当前活动尚未设定举办日或结束时间；未设定时暂按不设期限生效，设定后新领取将自动同步。',
    };
  }
  const t = Date.parse(eventEndsAt);
  if (t <= nowMs) {
    return {
      tone: 'warn',
      text: `当前活动结束时间（${formatTimestamp(eventEndsAt)}）已过；如需继续开放领取，建议改选其他有效期或调整活动日程。`,
    };
  }
  return { tone: 'info', text: `将与本活动结束时间同步（${formatTimestamp(eventEndsAt)}）` };
}

/* --------------------------------------------------------------------------
   Reusable Intake Defaults Editor (used in Event Settings, Profiles & intake dialogs)
   -------------------------------------------------------------------------- */

export type IntakeDefaultsEditorProps = {
  value: CustomerPortalIntakeDefaults;
  onChange: (next: CustomerPortalIntakeDefaults) => void;
  disabled?: boolean;
  compact?: boolean;
};

export type IntakeQuotaFieldProps = {
  value: CustomerPortalIntakeDefaults;
  onChange: (next: CustomerPortalIntakeDefaults) => void;
  disabled?: boolean;
  idPrefix?: string;
};

export function IntakeQuotaField({
  value,
  onChange,
  disabled = false,
  idPrefix,
}: IntakeQuotaFieldProps) {
  const autoId = useId();
  const prefix = idPrefix ?? autoId;
  const [showAdvancedVisits, setShowAdvancedVisits] = useState(value.maxVisits > 0);

  function update(patch: Partial<CustomerPortalIntakeDefaults>) {
    onChange({ ...value, ...patch });
  }

  return (
    <div className="portal-intake-field">
      <div className="portal-intake-label-row">
        <label className="portal-intake-label" htmlFor={`${prefix}-max-claims`}>
          <Users size={14} aria-hidden="true" />
          <span>可加入客户人数上限</span>
        </label>
        <button
          type="button"
          className="portal-intake-chevron-btn"
          aria-expanded={showAdvancedVisits}
          aria-controls={`${prefix}-max-visits`}
          aria-label={showAdvancedVisits ? '收起访问人数上限' : '展开访问人数上限'}
          title={showAdvancedVisits ? '收起访问人数上限' : '展开访问人数上限'}
          disabled={disabled}
          onClick={() => setShowAdvancedVisits(v => !v)}
        >
          {!showAdvancedVisits && value.maxVisits > 0 && (
            <span className="portal-intake-chevron-tag">访问≤{value.maxVisits}</span>
          )}
          {showAdvancedVisits
            ? <ChevronUp size={14} aria-hidden="true" />
            : <ChevronDown size={14} aria-hidden="true" />}
        </button>
      </div>
      <div className="portal-intake-number-row">
        <input
          id={`${prefix}-max-claims`}
          type="number"
          inputMode="numeric"
          min={0}
          max={10000}
          step={1}
          disabled={disabled}
          placeholder="留空或 0 为不限"
          className="portal-intake-input portal-intake-input--num"
          value={value.maxClaims > 0 ? value.maxClaims : ''}
          onChange={e => {
            const raw = e.target.value === '' ? 0 : Math.max(0, Math.min(10000, Math.floor(Number(e.target.value) || 0)));
            update({ maxClaims: raw });
          }}
        />
        <button
          type="button"
          className="portal-intake-step-btn"
          disabled={disabled}
          title="在当前值上 +10 人"
          aria-label="在当前值上 +10 人"
          onClick={() => update({ maxClaims: Math.min(10000, Math.max(0, value.maxClaims) + 10) })}
        >
          +10人
        </button>
      </div>
      {showAdvancedVisits && (
        <div className="portal-intake-visits-sub">
          <label className="portal-intake-sublabel" htmlFor={`${prefix}-max-visits`}>
            访问人数上限
          </label>
          <input
            id={`${prefix}-max-visits`}
            type="number"
            inputMode="numeric"
            min={0}
            max={1000000}
            step={1}
            disabled={disabled}
            placeholder="建议按预期客户数的 3–5 倍设置（如 300 次），0 表示不设上限。"
            title="建议按预期客户数的 3–5 倍设置（如 300 次），0 表示不设上限。"
            className="portal-intake-input portal-intake-input--visits"
            value={value.maxVisits > 0 ? value.maxVisits : ''}
            onChange={e => {
              const raw = e.target.value === '' ? 0 : Math.max(0, Math.min(1000000, Math.floor(Number(e.target.value) || 0)));
              update({ maxVisits: raw });
            }}
          />
        </div>
      )}
    </div>
  );
}

export type IntakeVerificationFieldProps = {
  value: CustomerPortalIntakeDefaults;
  onChange: (next: CustomerPortalIntakeDefaults) => void;
  disabled?: boolean;
  idPrefix?: string;
};

export function IntakeVerificationField({
  value,
  onChange,
  disabled = false,
  idPrefix,
}: IntakeVerificationFieldProps) {
  const autoId = useId();
  const prefix = idPrefix ?? autoId;
  const [showPasscode, setShowPasscode] = useState(false);

  const answers = value.answers.length > 0 ? value.answers : [''];

  function update(patch: Partial<CustomerPortalIntakeDefaults>) {
    onChange({ ...value, ...patch });
  }

  function setVerificationMode(mode: CustomerPortalIntakeVerificationMode) {
    if (mode === 'qa') {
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
    <div className="portal-intake-field">
      <span className="portal-intake-label">
        <KeyRound size={14} aria-hidden="true" />
        <span>领取验证</span>
      </span>

      <SegmentedControl
        value={value.verificationMode}
        onValueChange={next => {
          if (next === 'none' || next === 'passcode' || next === 'qa') {
            setVerificationMode(next);
          }
        }}
        disabled={disabled}
        size="sm"
        scene="crisp"
        fullWidth
        className="portal-intake-verify-seg"
      >
        <SegmentedControlItem value="none">无需验证</SegmentedControlItem>
        <SegmentedControlItem value="passcode">口令（Passcode）</SegmentedControlItem>
        <SegmentedControlItem value="qa">安全问答</SegmentedControlItem>
      </SegmentedControl>

      {value.verificationMode === 'passcode' && (
        <div className="portal-intake-subbox">
          <label className="portal-intake-sublabel" htmlFor={`${prefix}-passcode`}>
            口令内容（1–80 字符，保存到设定档后可一键套用）
          </label>
          <div className="portal-intake-secret-row">
            <input
              id={`${prefix}-passcode`}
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
          <label className="portal-intake-sublabel" htmlFor={`${prefix}-qa-question`}>
            <HelpCircle size={13} aria-hidden="true" /> 安全问题（将在公开招单页面展示给客户）
          </label>
          <input
            id={`${prefix}-qa-question`}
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
  );
}

export function IntakeDefaultsEditor({
  value,
  onChange,
  disabled = false,
  compact = false,
}: IntakeDefaultsEditorProps) {
  return (
    <div className={compact ? 'portal-intake-fields portal-intake-fields--compact' : 'portal-intake-fields'}>
      <IntakeQuotaField value={value} onChange={onChange} disabled={disabled} />
      <IntakeVerificationField value={value} onChange={onChange} disabled={disabled} />
    </div>
  );
}

/* --------------------------------------------------------------------------
   Public Intake Mother Links Section (Slimmed: dialogs are now owned by parent)
   -------------------------------------------------------------------------- */

export type CustomerPortalIntakeManagerProps = {
  scope: TaskManagementScope;
  eventPriorityMode: EventPriorityMode;
  eventStatus: string;
  eventEndsAt?: string | null;
  chatRooms: readonly CustomerPortalChatRoomOption[];
  intakeLinks: readonly CustomerPortalTypedIntakeLinkSummary[];
  onCreateIntake: () => void;
  onEditIntake: (link: CustomerPortalTypedIntakeLinkSummary) => void;
  onChanged: (banner?: { tone: 'ok' | 'warn'; text: string }) => void;
};

export function isIntakeStoppedByEventEnd(
  link: Pick<CustomerPortalTypedIntakeLinkSummary, 'status' | 'childExpiryMode'>,
  eventEndsAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (link.status !== 'active' || link.childExpiryMode !== 'until_event_end' || !eventEndsAt) return false;
  const t = Date.parse(eventEndsAt);
  return !Number.isNaN(t) && t <= nowMs;
}

export function resolveIntakeCardStatus(
  link: Pick<CustomerPortalTypedIntakeLinkSummary, 'status' | 'childExpiryMode'>,
  eventEndsAt: string | null | undefined,
  nowMs: number = Date.now(),
): { label: string; tone: string; eventEnded: boolean } {
  if (isIntakeStoppedByEventEnd(link, eventEndsAt, nowMs)) {
    return { label: '活动已结束（停止新领）', tone: 'muted', eventEnded: true };
  }
  switch (link.status) {
    case 'active': return { label: '招单进行中', tone: 'ok', eventEnded: false };
    case 'full': return { label: '已达名额上限', tone: 'warn', eventEnded: false };
    case 'visit_limit_reached': return { label: '已达访问上限', tone: 'warn', eventEnded: false };
    case 'expired': return { label: '已过期', tone: 'muted', eventEnded: false };
    case 'revoked': return { label: '已停用', tone: 'danger', eventEnded: false };
  }
}

export function CustomerPortalIntakeManager({
  scope,
  eventPriorityMode,
  eventStatus,
  eventEndsAt,
  chatRooms,
  intakeLinks,
  onCreateIntake,
  onEditIntake,
  onChanged,
}: CustomerPortalIntakeManagerProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [bulkRevokeTarget, setBulkRevokeTarget] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [bulkConfirmChecked, setBulkConfirmChecked] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [showRevoked, setShowRevoked] = useState(false);
  const requestRef = useRef<AbortController | null>(null);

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
            onClick={onCreateIntake}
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
            const meta = resolveIntakeCardStatus(link, eventEndsAt);
            const progress = getIntakeQuotaProgress(link.claimCount, link.maxClaims);
            const url = link.token ? buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, link.token) : null;
            const fieldPolicySummary = summarizePortalFieldPolicy(link.effectiveFieldPolicy, eventPriorityMode, {
              showProductQuickPresets: link.effectiveShowProductQuickPresets,
            });
            const aiPolicyTags = summarizePortalAiPolicyTags(link.effectiveFieldPolicy, {
              accessMode: link.accessMode,
            });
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
                        onClick={() => onEditIntake(link)}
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
                  {meta.eventEnded && (
                    <p className="portal-intake-progress-alert">
                      <AlertTriangle size={13} aria-hidden="true" /> 已过活动结束时间（{formatTimestamp(eventEndsAt)}），新客户已停止领取；既有子链接未被撤销。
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
                    {summarizeIntakeChildExpiry(
                      link.childExpiryMode,
                      link.childExpiryDays,
                      eventEndsAt,
                      link.childExpiryOffsetDays,
                      link.childExpiryExactAt,
                      link.expiresAt,
                    )}
                  </span>
                  {link.showTeamName === true && (
                    <span className="portal-intake-chip">显示团队名</span>
                  )}
                  {link.showEventName === false && (
                    <span className="portal-intake-chip">隐藏活动名</span>
                  )}
                  <span className="portal-intake-chip" title={fieldPolicySummary}>
                    {link.fieldPolicyOverride ? '自定义字段规则' : '继承活动默认规则'}
                  </span>
                  {!link.effectiveShowProductQuickPresets && (
                    <span className="portal-intake-chip" title="已对客户隐藏商品名快捷输入按钮">
                      隐藏商品名快捷按钮
                    </span>
                  )}
                  {aiPolicyTags.map(tag => (
                    <span key={tag} className="portal-intake-chip" title={fieldPolicySummary}>
                      {tag.includes('AI') && <Sparkles size={12} aria-hidden="true" />}
                      {tag}
                    </span>
                  ))}
                  {link.noticeOverride && (
                    <span className="portal-intake-chip">
                      {link.noticeOverride.enabled ? '自定义告知' : '已关闭告知'}
                    </span>
                  )}
                  {link.cutoffLocked && (
                    <span className="portal-intake-chip">子链接默认截单</span>
                  )}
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

      {/* Revoke Mother Link Only Dialog */}
      <Dialog open={revokeTarget !== null} onOpenChange={open => { if (!open && !actionBusy) setRevokeTarget(null); }}>
        <DialogContent size="sm" scene="crisp" className="portal-page__dialog-content">
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>停用此公开招单母链接？</DialogTitle>
            <DialogDescription>
              停用后，外部访客将无法再通过此入口领取新链接或自助找回；<strong>此前已派生的 {revokeTarget?.activeSpawnedCount ?? 0} 条客户专属子链接仍可继续正常使用</strong>。
            </DialogDescription>
          </DialogHeader>
          {actionError && (
            <DialogBody className="portal-page__dialog-body">
              <p className="portal-intake-error" role="alert">{actionError}</p>
            </DialogBody>
          )}
          <DialogFooter className="portal-page__dialog-footer">
            <Button variant="ghost" disabled={actionBusy} onClick={() => setRevokeTarget(null)}>取消</Button>
            <Button variant="danger" disabled={actionBusy} onClick={handleConfirmRevoke}>
              {actionBusy ? '停用中…' : '确认停用母链接'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Emergency Bulk Revoke Spawned Child Links Dialog */}
      <Dialog open={bulkRevokeTarget !== null} onOpenChange={open => { if (!open && !actionBusy) setBulkRevokeTarget(null); }}>
        <DialogContent size="sm" scene="crisp" className="portal-page__dialog-content">
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>紧急止血：一键撤销全部派生子链接</DialogTitle>
            <DialogDescription>
              此操作将立即撤销由「{bulkRevokeTarget?.label || `公开招单入口 #${bulkRevokeTarget?.tokenHint}`}」派生的全部{' '}
              <strong>{bulkRevokeTarget?.activeSpawnedCount ?? 0}</strong> 条生效客户子链接（管理端手动建立的普通单客链接不受影响）。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body portal-intake-dialog-body">
            {(bulkRevokeTarget?.spawnedWithRecordedCount ?? 0) > 0 && (
              <div className="portal-intake-limit-banner" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>
                  注意：其中有 <strong>{bulkRevokeTarget?.spawnedWithRecordedCount}</strong> 位客户名下已有现场购买记录。撤销链接仅断开客户访问权限，不会删除既有任务与账目。
                </span>
              </div>
            )}
            <label
              className="portal-page__switch-inline portal-page__switch-inline--danger"
              data-checked={bulkConfirmChecked || undefined}
            >
              <span className="portal-page__switch-text">
                <strong>确认紧急撤销全部派生子链接</strong>
                <small>立即作废该母链接派生的全部生效子链接，且此操作不可撤销。</small>
              </span>
              <span className="portal-page__toggle">
                <input
                  type="checkbox"
                  disabled={actionBusy}
                  checked={bulkConfirmChecked}
                  onChange={e => setBulkConfirmChecked(e.target.checked)}
                />
                <span className="portal-page__toggle-track" aria-hidden="true" />
              </span>
            </label>
            {actionError && <p className="portal-intake-error" role="alert">{actionError}</p>}
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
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
