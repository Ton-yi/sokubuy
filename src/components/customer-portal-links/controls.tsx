import type { EventPriorityMode } from '../../domain/priority.ts';
import { Lock, MessageSquare } from 'lucide-react';
import { type CustomerPortalLinkSummary, type CustomerPortalChatRoomOption, summarizePortalFieldPolicy, summarizePortalChatPermissions, type CustomerPortalAccessMode } from '../../lib/customer-portal.ts';
import { type ExpiryDaysChoice, tryResolveExpiryDays } from '../../lib/customer-portal-settings.ts';
import { FrostedDateTimePicker } from '../FrostedDateTimePicker.tsx';
import { isValidIsoDateTime } from '../../lib/frosted-datetime-model.ts';
import { summarizePortalAiPolicyTags } from '../../lib/portal-ai-policy-editor.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { chatPermissionLabels, type EditExpiry, expiryLabels, type Expiry, expiryDaysLabels, accessLabels, accessDescriptions } from './model.ts';

export function LinkOverrideBadges({
  link,
  chatRooms,
  supportsStage8fControls,
  eventPriorityMode,
}: {
  link: CustomerPortalLinkSummary;
  chatRooms: readonly CustomerPortalChatRoomOption[];
  supportsStage8fControls: boolean;
  eventPriorityMode: EventPriorityMode;
}) {
  const hasFieldOverride = link.fieldPolicyOverride != null;
  const hideQuickPresets = link.effectiveShowProductQuickPresets === false;
  const fieldOverrideSummary = hasFieldOverride
    ? summarizePortalFieldPolicy(link.fieldPolicyOverride!, eventPriorityMode, {
        showProductQuickPresets: link.effectiveShowProductQuickPresets,
      })
    : '';
  const aiOverrideTags = hasFieldOverride
    ? summarizePortalAiPolicyTags(link.fieldPolicyOverride!, { onlyRestrictions: true })
    : [];
  const noticeOverride = link.noticeOverride ?? null;
  const chatPerms = link.chatPermissions ?? [];
  const showCutoff = supportsStage8fControls && Boolean(link.effectiveCutoffLocked);
  const showRealtimeBlocked = supportsStage8fControls && link.effectiveAllowRealtimeImport === false;
  const showChatCount = chatRooms.length > 0 || chatPerms.length > 0;
  const fromIntake = Boolean(link.sourceIntakeId);
  const hasCollision = Boolean(link.customerIdentity?.hasCollision);
  const hasPin = Boolean(link.hasRecoveryPin);
  const pinLocked = Boolean(link.recoveryPinLocked);
  if (!hasFieldOverride && !hideQuickPresets && !noticeOverride && !showCutoff && !showRealtimeBlocked && !showChatCount
    && !fromIntake && !hasCollision && !hasPin && !pinLocked) return null;

  const roomLabelById = new Map(chatRooms.map(room => [room.id, room.label] as const));
  const chatTitle = chatPerms
    .map(grant => `${roomLabelById.get(grant.roomId) ?? '聊天室'}（${chatPermissionLabels[grant.permission]}）`)
    .join('、');

  return (
    <>
      {fromIntake && (
        <span
          className="portal-page__badge"
          data-tone="info"
          title={link.sourceIntakeLabel ? `来自公开招单：${link.sourceIntakeLabel}` : '来自公开招单母链接'}
        >
          公开招单{link.sourceIntakeLabel ? ` · ${link.sourceIntakeLabel}` : ''}
        </span>
      )}
      {hasCollision && (
        <span
          className="portal-page__badge"
          data-tone="warn"
          title={`本活动存在同名客户，已自动附加尾码 #${link.customerIdentity?.nameSuffix ?? ''}，可随时改名或合并`}
        >
          同名尾码 #{link.customerIdentity?.nameSuffix ?? ''}
        </span>
      )}
      {pinLocked ? (
        <span className="portal-page__badge" data-tone="warn" title="该链接的 6 位找回码因多次试错已锁定，客户在专属页重设或管理员轮换后恢复">
          找回码已锁定
        </span>
      ) : hasPin ? (
        <span className="portal-page__badge" data-tone="neutral" title="客户已启用 6 位跨装置找回码">
          已设找回码
        </span>
      ) : null}
      {showCutoff && (
        <span className="portal-page__badge" data-tone="warn" title={link.cutoffLocked ? '此链接已开启截单锁定' : '活动整场截单锁定生效中'}>
          <Lock size={10} aria-hidden="true" />
          已截单
        </span>
      )}
      {showRealtimeBlocked && (
        <span className="portal-page__badge" data-tone="neutral" title="活动进行中禁止修改需求">
          活动期禁改
        </span>
      )}
      {showChatCount && (
        <span className="portal-page__badge ui-num" data-tone="info" title={chatTitle}>
          <MessageSquare size={10} aria-hidden="true" />
          {(link.chatPermissionsOverride ?? chatPerms.length > 0) ? '自定义' : '跟随活动默认'} · {summarizePortalChatPermissions(chatPerms, chatRooms)}
        </span>
      )}
      {hasFieldOverride && (
        <span className="portal-page__badge" data-tone="override" title={fieldOverrideSummary}>
          自定义字段
        </span>
      )}
      {hideQuickPresets && (
        <span className="portal-page__badge" data-tone="neutral" title="已对客户隐藏商品名快捷输入按钮">
          隐藏商品名快捷按钮
        </span>
      )}
      {aiOverrideTags.map(tag => (
        <span key={tag} className="portal-page__badge" data-tone="neutral" title={fieldOverrideSummary}>
          {tag}
        </span>
      ))}
      {noticeOverride && (
        <span
          className="portal-page__badge"
          data-tone={noticeOverride.enabled ? 'override' : 'neutral'}
          title={noticeOverride.enabled ? noticeOverride.title : '此链接已关闭告知弹窗'}
        >
          {noticeOverride.enabled ? '自定义告知' : '已关闭告知'}
        </span>
      )}
    </>
  );
}

/* --------------------------------------------------------------------------
   Rule editor grouping: "advanced / override" header with a custom-count chip.
   Shared by LinkRuleEditor and IntakeRuleEditor so both dialogs read the same.
   -------------------------------------------------------------------------- */
export function OverrideGroupHead({ id, customCount }: { id: string; customCount: number }) {
  return (
    <div className="portal-page__rule-group-head">
      <div className="portal-page__rule-group-lead">
        <strong id={id} className="portal-page__rule-group-title">进阶与覆写规则</strong>
        <small className="portal-page__rule-group-hint">未单独设置的项目会随本活动默认规则自动更新。</small>
      </div>
      <span className="portal-page__rule-group-count ui-num" data-tone={customCount > 0 ? 'custom' : 'inherit'}>
        <i className="portal-page__status-dot" aria-hidden="true" />
        {customCount > 0 ? `已自定义 ${customCount} 项` : '全部沿用活动默认'}
      </span>
    </div>
  );
}

/* --------------------------------------------------------------------------
   Shared Form Controls: Expiry, DefaultExpiryDays, Access, FieldPolicy, Notice
   -------------------------------------------------------------------------- */
export function ExpiryControl({
  value,
  onChange,
  custom,
  onCustomChange,
  includeKeep, disabled = false,
  keepLabel,
  keepHint,
  idPrefix,
  defaultAnchorIso,
  eventStartDate,
  eventEndDate,
}: {
  value: EditExpiry;
  onChange: (value: EditExpiry) => void;
  custom: string;
  onCustomChange: (value: string) => void;
  includeKeep?: boolean;
  disabled?: boolean;
  keepLabel?: string;
  keepHint?: string;
  idPrefix: string;
  defaultAnchorIso?: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
}) {
  // `custom` may hold a full ISO string or a legacy local `YYYY-MM-DDTHH:mm`; hand the picker a real ISO instant.
  const customIso = isValidIsoDateTime(custom) ? new Date(custom).toISOString() : null;
  return (
    <div className="portal-page__field">
      <div className="portal-page__inline-row">
        <span id={`${idPrefix}-expiry`}>有效期</span>
        <div className="portal-page__segmented-scroll">
          <SegmentedControl<EditExpiry>
            disabled={disabled}
            aria-labelledby={`${idPrefix}-expiry`}
            size="sm"
            scene="crisp"
            value={value}
            onValueChange={onChange}
          >
            {includeKeep && <SegmentedControlItem value="keep">{keepLabel ?? '保持不变'}</SegmentedControlItem>}
            {(Object.keys(expiryLabels) as Expiry[]).map(key => (
              <SegmentedControlItem key={key} value={key}>
                {expiryLabels[key]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>
      {value === 'custom' && (
        <div className="portal-page__field">
          <span id={`${idPrefix}-expiry-custom-label`}>到期时间</span>
          <FrostedDateTimePicker
            id={`${idPrefix}-expiry-custom`}
            value={customIso}
            onChange={nextIso => onCustomChange(nextIso ?? '')}
            defaultAnchorIso={defaultAnchorIso}
            eventStartDate={eventStartDate}
            eventEndDate={eventEndDate}
            placeholder="选择截止日期时间"
            ariaLabel="到期时间"
            disabled={disabled}
          />
        </div>
      )}
      {value === 'keep' && keepHint && (
        <small className="portal-page__hint">{keepHint}</small>
      )}
      {value === 'none' && (
        <small className="portal-page__hint">活动结束或完成结算后，客户仍只能查看，不能再修改。</small>
      )}
    </div>
  );
}

export function DefaultExpiryDaysControl({
  value,
  onChange,
  customDays,
  onCustomDaysChange,
  idPrefix,
  label = '默认有效期',
  disabled = false,
}: {
  value: ExpiryDaysChoice;
  onChange: (value: ExpiryDaysChoice) => void;
  customDays: string;
  onCustomDaysChange: (value: string) => void;
  idPrefix: string;
  label?: string;
  disabled?: boolean;
}) {
  const invalidDays = tryResolveExpiryDays(value, customDays) === 'invalid';
  return (
    <div className="portal-page__field">
      <div className="portal-page__inline-row">
        <span id={`${idPrefix}-default-expiry`}>{label}</span>
        <div className="portal-page__segmented-scroll">
          <SegmentedControl<ExpiryDaysChoice>
            aria-labelledby={`${idPrefix}-default-expiry`}
            size="sm"
            scene="crisp"
            disabled={disabled}
            value={value}
            onValueChange={onChange}
          >
            {(Object.keys(expiryDaysLabels) as ExpiryDaysChoice[]).map(key => (
              <SegmentedControlItem key={key} value={key}>
                {expiryDaysLabels[key]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>
      {value === 'custom' && (
        <div className="portal-page__days-input-row">
          <input
            id={`${idPrefix}-custom-days`}
            type="number"
            inputMode="numeric"
            min={1}
            max={365}
            step={1}
            disabled={disabled}
            value={customDays}
            aria-label="自定义默认有效天数"
            aria-invalid={invalidDays || undefined}
            aria-describedby={invalidDays ? `${idPrefix}-days-error` : undefined}
            onChange={event => onCustomDaysChange(event.currentTarget.value)}
          />
          <span className="portal-page__days-suffix">天（1–365）</span>
        </div>
      )}
      {invalidDays && <small id={`${idPrefix}-days-error`} className="portal-page__error">请填写 1 至 365 之间的整数天数。</small>}
      {value === 'none' && (
        <small className="portal-page__hint">活动结束或完成结算后，客户仍只能查看，不能再修改。</small>
      )}
    </div>
  );
}

export function AccessControl({
  value,
  onChange,
  idPrefix,
  label = '客户权限',
  disabled = false,
}: {
  value: CustomerPortalAccessMode;
  onChange: (value: CustomerPortalAccessMode) => void;
  idPrefix: string;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <div className="portal-page__field">
      <span id={`${idPrefix}-access`}>{label}</span>
      <SegmentedControl<CustomerPortalAccessMode>
        aria-labelledby={`${idPrefix}-access`}
        size="sm"
        scene="crisp"
        fullWidth
        disabled={disabled}
        value={value}
        onValueChange={onChange}
      >
        <SegmentedControlItem value="read_only">{accessLabels.read_only}</SegmentedControlItem>
        <SegmentedControlItem value="editable">{accessLabels.editable}</SegmentedControlItem>
      </SegmentedControl>
      <small className="portal-page__hint">{accessDescriptions[value]}</small>
    </div>
  );
}
