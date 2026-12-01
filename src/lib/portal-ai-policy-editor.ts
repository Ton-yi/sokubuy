import {
  cloneCustomerPortalFieldPolicy,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  resolveEffectivePortalAiPolicy,
  type CustomerPortalAccessMode,
  type CustomerPortalAuditEvent,
  type CustomerPortalFieldPolicy,
} from './customer-portal.ts';
import {
  normalizeAllowedAiModels,
  TWEET_AI_MODEL_LABELS,
  TWEET_AI_MODELS,
  type TweetAiModelId,
} from './tweet-ai-autofill.ts';

export type PortalAiEditorState = {
  aiAutofillEnabled: boolean;
  selectedModels: TweetAiModelId[];
  selectedModelSet: ReadonlySet<TweetAiModelId>;
  allModelsSelected: boolean;
  noModelsSelected: boolean;
  allowAiVision: boolean;
  allowCatalogImageUpload: boolean;
  visionControlDisabled: boolean;
  inactiveBecauseAllowAddOff: boolean;
};

function omitAllowedAiModels(policy: CustomerPortalFieldPolicy): CustomerPortalFieldPolicy {
  const { allowedAiModels: _omitted, ...rest } = policy;
  return rest;
}

export function derivePortalAiEditorState(
  policy: CustomerPortalFieldPolicy | null | undefined,
): PortalAiEditorState {
  const source = policy ?? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
  const effective = resolveEffectivePortalAiPolicy(source);
  const selectedModels = effective.allowedAiModels === null
    ? [...TWEET_AI_MODELS]
    : [...effective.allowedAiModels];
  return {
    aiAutofillEnabled: effective.aiAutofillEnabled,
    selectedModels,
    selectedModelSet: new Set(selectedModels),
    allModelsSelected: selectedModels.length === TWEET_AI_MODELS.length,
    noModelsSelected: selectedModels.length === 0,
    allowAiVision: effective.allowAiVision,
    allowCatalogImageUpload: effective.allowCatalogImageUpload,
    visionControlDisabled: !effective.aiAutofillEnabled,
    inactiveBecauseAllowAddOff: !source.allowAdd,
  };
}

export function setPortalAiAutofillEnabled(
  policy: CustomerPortalFieldPolicy,
  enabled: boolean,
): CustomerPortalFieldPolicy {
  const base = cloneCustomerPortalFieldPolicy(policy);
  if (!enabled) {
    return {
      ...base,
      aiAutofillEnabled: false,
    };
  }
  if (base.allowedAiModels !== undefined && base.allowedAiModels.length === 0) {
    return {
      ...omitAllowedAiModels(base),
      aiAutofillEnabled: true,
    };
  }
  return {
    ...base,
    aiAutofillEnabled: true,
  };
}

export function togglePortalAiModel(
  policy: CustomerPortalFieldPolicy,
  modelId: TweetAiModelId,
): CustomerPortalFieldPolicy {
  const base = cloneCustomerPortalFieldPolicy(policy);
  const currentSelected = base.allowedAiModels === undefined
    ? [...TWEET_AI_MODELS]
    : normalizeAllowedAiModels(base.allowedAiModels);
  const wasEmpty = currentSelected.length === 0;
  const isSelected = currentSelected.includes(modelId);
  const nextSelected = isSelected
    ? currentSelected.filter(id => id !== modelId)
    : normalizeAllowedAiModels([...currentSelected, modelId]);

  if (nextSelected.length === 0) {
    return {
      ...base,
      aiAutofillEnabled: false,
      allowedAiModels: [],
    };
  }

  if (nextSelected.length === TWEET_AI_MODELS.length) {
    return {
      ...omitAllowedAiModels(base),
      ...(wasEmpty ? { aiAutofillEnabled: true } : {}),
    };
  }

  return {
    ...base,
    ...(wasEmpty ? { aiAutofillEnabled: true } : {}),
    allowedAiModels: nextSelected,
  };
}

export function selectAllPortalAiModels(
  policy: CustomerPortalFieldPolicy,
): CustomerPortalFieldPolicy {
  const base = cloneCustomerPortalFieldPolicy(policy);
  const wasEmpty = base.allowedAiModels !== undefined && base.allowedAiModels.length === 0;
  return {
    ...omitAllowedAiModels(base),
    ...(wasEmpty ? { aiAutofillEnabled: true } : {}),
  };
}

export function setPortalAiVisionAllowed(
  policy: CustomerPortalFieldPolicy,
  allowed: boolean,
): CustomerPortalFieldPolicy {
  const base = cloneCustomerPortalFieldPolicy(policy);
  return {
    ...base,
    allowAiVision: allowed,
  };
}

export function setPortalCatalogImageUploadAllowed(
  policy: CustomerPortalFieldPolicy,
  allowed: boolean,
): CustomerPortalFieldPolicy {
  const base = cloneCustomerPortalFieldPolicy(policy);
  return {
    ...base,
    allowCatalogImageUpload: allowed,
  };
}

export function summarizePortalAiPolicyTags(
  policy: CustomerPortalFieldPolicy,
  options: { accessMode?: CustomerPortalAccessMode; onlyRestrictions?: boolean } = {},
): string[] {
  const { accessMode = 'editable', onlyRestrictions = false } = options;
  const ai = resolveEffectivePortalAiPolicy(policy);
  const tags: string[] = [];

  if (onlyRestrictions) {
    if (!ai.aiAutofillEnabled) {
      tags.push('关闭 AI 填单');
    } else {
      if (ai.allowedAiModels !== null && ai.allowedAiModels.length < TWEET_AI_MODELS.length) {
        tags.push(`AI 模型：${ai.allowedAiModels.map(id => TWEET_AI_MODEL_LABELS[id]).join('／')}`);
      }
      if (!ai.allowAiVision) {
        tags.push('AI 仅文字');
      }
    }
    if (!ai.allowCatalogImageUpload) {
      tags.push('禁止补空品书图');
    }
    return tags;
  }

  if (accessMode === 'read_only' || !policy.allowAdd) {
    return tags;
  }

  if (!ai.aiAutofillEnabled) {
    tags.push('关闭 AI 填单');
  } else {
    if (ai.allowedAiModels !== null && ai.allowedAiModels.length < TWEET_AI_MODELS.length) {
      tags.push(`AI 模型：${ai.allowedAiModels.map(id => TWEET_AI_MODEL_LABELS[id]).join('／')}`);
    } else {
      tags.push('AI 填单已开启');
    }
    if (!ai.allowAiVision) {
      tags.push('AI 仅文字');
    }
  }

  if (!ai.allowCatalogImageUpload) {
    tags.push('禁止补空品书图');
  } else {
    tags.push('可补空品书图');
  }

  return tags;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function summarizeBoothMetadataDetails(
  details: Record<string, unknown>,
  eventKind?: CustomerPortalAuditEvent['eventKind'],
): string | null {
  const meta = eventKind === 'booth_metadata_filled'
    ? details
    : isPlainRecord(details.boothMetadata)
      ? details.boothMetadata
      : null;
  if (!meta) return null;

  const filled: string[] = [];
  if (meta.boothNameFilled === true) filled.push('社团名');
  if (meta.boothInfoUrlFilled === true) filled.push('摊位链接');
  const rawCount = meta.catalogImageCount;
  const imgCount = typeof rawCount === 'number' && Number.isSafeInteger(rawCount) && rawCount > 0 ? rawCount : null;
  if (meta.catalogImagesFilled === true || imgCount !== null) {
    filled.push(imgCount !== null ? `品书图 ${imgCount} 张` : '品书图');
  }
  return filled.length > 0 ? `补全 ${filled.join('、')}` : null;
}
