import { normalizeAllowedPriorities, type EventPriorityMode } from '../../domain/priority.ts';
import { summarizePortalPriority } from '../customer-portal-settings.ts';
import { normalizeAllowedAiModels, TWEET_AI_MODELS, TWEET_AI_MODEL_LABELS } from '../tweet-ai-autofill.ts';
import type { CustomerPortalProfileScopeKind, CustomerPortalProfileExpiryMode, CustomerPortalFieldPolicy, EffectivePortalAiPolicy, CustomerPortalConfigurableFieldKey } from './types.ts';

export function isCustomerPortalProfileScopeKind(value: unknown): value is CustomerPortalProfileScopeKind {
  return value === 'existing_customer' || value === 'new_customer' || value === 'public_intake';
}

export function isCustomerPortalProfileExpiryMode(value: unknown): value is CustomerPortalProfileExpiryMode {
  return value === 'days' || value === 'never' || value === 'exact_datetime' || value === 'until_event_end';
}

export const DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY: CustomerPortalFieldPolicy = Object.freeze({
  allowAdd: true, allowRemove: true, referenceUnitPriceMinor: 'optional', maxUnitPriceMinor: 'optional',
  priority: 'optional', note: 'optional',
});

export function cloneCustomerPortalFieldPolicy(
  policy: CustomerPortalFieldPolicy | null | undefined,
): CustomerPortalFieldPolicy {
  const source = policy ?? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
  return {
    allowAdd: source.allowAdd,
    allowRemove: source.allowRemove,
    referenceUnitPriceMinor: source.referenceUnitPriceMinor,
    maxUnitPriceMinor: source.maxUnitPriceMinor,
    priority: source.priority,
    note: source.note,
    ...(source.allowedPriorities !== undefined
      ? { allowedPriorities: normalizeAllowedPriorities(source.allowedPriorities) }
      : {}),
    ...(source.aiAutofillEnabled !== undefined ? { aiAutofillEnabled: source.aiAutofillEnabled } : {}),
    ...(source.allowedAiModels !== undefined
      ? { allowedAiModels: normalizeAllowedAiModels(source.allowedAiModels) }
      : {}),
    ...(source.allowAiVision !== undefined ? { allowAiVision: source.allowAiVision } : {}),
    ...(source.allowCatalogImageUpload !== undefined
      ? { allowCatalogImageUpload: source.allowCatalogImageUpload }
      : {}),
  };
}

export function resolveEffectivePortalAiPolicy(policy: CustomerPortalFieldPolicy | null | undefined): EffectivePortalAiPolicy {
  const allowedAiModels = policy?.allowedAiModels === undefined
    ? null
    : normalizeAllowedAiModels(policy.allowedAiModels);
  const aiAutofillEnabled = (policy?.aiAutofillEnabled ?? true)
    && (allowedAiModels === null || allowedAiModels.length > 0);
  return {
    aiAutofillEnabled,
    allowedAiModels,
    allowAiVision: policy?.allowAiVision ?? true,
    allowCatalogImageUpload: policy?.allowCatalogImageUpload ?? true,
  };
}

export const FIELD_LABELS: Record<CustomerPortalConfigurableFieldKey, string> = {
  referenceUnitPriceMinor: '参考单价', maxUnitPriceMinor: '单价上限', priority: '优先级', note: '备注',
};
export const FIELD_KEYS = Object.keys(FIELD_LABELS) as CustomerPortalConfigurableFieldKey[];

export function sameCustomerPortalFieldPolicy(a: CustomerPortalFieldPolicy | null | undefined,
  b: CustomerPortalFieldPolicy | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  if ((a.allowedPriorities === undefined) !== (b.allowedPriorities === undefined)
    || normalizeAllowedPriorities(a.allowedPriorities ?? []).join() !== normalizeAllowedPriorities(b.allowedPriorities ?? []).join()) return false;
  if ((a.aiAutofillEnabled ?? true) !== (b.aiAutofillEnabled ?? true)
    || (a.allowAiVision ?? true) !== (b.allowAiVision ?? true)
    || (a.allowCatalogImageUpload ?? true) !== (b.allowCatalogImageUpload ?? true)
    || (a.allowedAiModels === undefined) !== (b.allowedAiModels === undefined)
    || normalizeAllowedAiModels(a.allowedAiModels ?? []).join() !== normalizeAllowedAiModels(b.allowedAiModels ?? []).join()) return false;
  return a.allowAdd === b.allowAdd && a.allowRemove === b.allowRemove && FIELD_KEYS.every(key => a[key] === b[key]);
}

export function summarizePortalFieldPolicy(
  policy: CustomerPortalFieldPolicy,
  eventPriorityMode: EventPriorityMode = 'three_tier',
  options?: { showProductQuickPresets?: boolean },
): string {
  const modes = { required: '必填', optional: '选填', hidden: '隐藏' };
  const parts = [policy.allowAdd ? '允许新增' : '禁止新增', policy.allowRemove ? '允许撤回' : '禁止撤回',
    ...FIELD_KEYS.map(key => key === 'priority' ? summarizePortalPriority(eventPriorityMode, policy) : FIELD_LABELS[key] + modes[policy[key]])];
  if (options?.showProductQuickPresets === false) {
    parts.push('隐藏商品名快捷按钮');
  }
  const ai = resolveEffectivePortalAiPolicy(policy);
  if (!ai.aiAutofillEnabled) {
    parts.push('关闭 AI 填单');
  } else {
    if (ai.allowedAiModels !== null && ai.allowedAiModels.length < TWEET_AI_MODELS.length) {
      parts.push(`AI 模型：${ai.allowedAiModels.map(id => TWEET_AI_MODEL_LABELS[id]).join('／')}`);
    }
    if (!ai.allowAiVision) {
      parts.push('AI 仅文字');
    }
  }
  if (!ai.allowCatalogImageUpload) {
    parts.push('禁止补空品书图');
  }
  return parts.join(' · ');
}
