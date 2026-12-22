import { type EventPriorityMode, type DemandPriority, FIVE_TIER_PRIORITIES, THREE_TIER_PRIORITIES, resolveEffectivePortalPriorities, allowedPrioritiesForEventMode, normalizeAllowedPriorities } from '../../domain/priority.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import { Fragment } from 'react';
import { Sparkles, Check } from 'lucide-react';
import { type CustomerPortalFieldPolicy, cloneCustomerPortalFieldPolicy, type CustomerPortalAccessMode, type CustomerPortalFieldMode } from '../../lib/customer-portal.ts';
import { derivePortalAiEditorState, setPortalAiAutofillEnabled, selectAllPortalAiModels, togglePortalAiModel, setPortalAiVisionAllowed, setPortalCatalogImageUploadAllowed } from '../../lib/portal-ai-policy-editor.ts';
import { TWEET_AI_MODELS, TWEET_AI_MODEL_LABELS } from '../../lib/tweet-ai-autofill.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { CONFIGURABLE_FIELDS, PRIORITY_FIELD_DESCRIPTIONS, fieldModeLabels } from './model.ts';

export function policyForSubmit(
  policy: CustomerPortalFieldPolicy,
  supportsPriorityControls: boolean,
): CustomerPortalFieldPolicy {
  const cloned = cloneCustomerPortalFieldPolicy(policy);
  if (supportsPriorityControls) return cloned;
  const { allowedPriorities: _unused, ...legacy } = cloned;
  return legacy;
}

export function FieldPolicyEditor({
  value,
  onChange,
  showProductQuickPresets = true,
  onShowProductQuickPresetsChange,
  showProductQuickPresetsDisabled = false,
  accessMode,
  idPrefix,
  compact = false,
  disabled = false,
  eventPriorityMode,
  supportsPriorityControls = true,
}: {
  value: CustomerPortalFieldPolicy;
  onChange: (next: CustomerPortalFieldPolicy) => void;
  showProductQuickPresets?: boolean;
  onShowProductQuickPresetsChange?: (next: boolean) => void;
  showProductQuickPresetsDisabled?: boolean;
  accessMode?: CustomerPortalAccessMode;
  idPrefix: string;
  compact?: boolean;
  disabled?: boolean;
  eventPriorityMode: EventPriorityMode;
  supportsPriorityControls?: boolean;
}) {
  const readOnly = accessMode === 'read_only';
  const priorityDisplay = usePriorityDisplayStyle();
  const priorityOff = eventPriorityMode === 'off';
  const aiState = derivePortalAiEditorState(value);
  const tierSet: readonly DemandPriority[] =
    eventPriorityMode === 'five_tier' ? FIVE_TIER_PRIORITIES : THREE_TIER_PRIORITIES;
  const effectiveAllowed = resolveEffectivePortalPriorities(eventPriorityMode, value.allowedPriorities);
  const effectiveSet = new Set<DemandPriority>(effectiveAllowed);
  const fullDefault = allowedPrioritiesForEventMode(eventPriorityMode);
  const matchesFullDefault =
    effectiveAllowed.length === fullDefault.length &&
    fullDefault.every(tier => effectiveSet.has(tier));
  const matchesThreeTier =
    eventPriorityMode === 'five_tier' &&
    effectiveAllowed.length === THREE_TIER_PRIORITIES.length &&
    THREE_TIER_PRIORITIES.every(tier => effectiveSet.has(tier));

  const applyAllowed = (next: readonly DemandPriority[]) => {
    onChange({ ...value, allowedPriorities: normalizeAllowedPriorities(next) });
  };

  const toggleTier = (tier: DemandPriority) => {
    if (effectiveSet.has(tier)) {
      if (effectiveSet.size <= 1) return;
      applyAllowed(effectiveAllowed.filter(active => active !== tier));
      return;
    }
    applyAllowed([...effectiveAllowed, tier]);
  };

  const handlePriorityModeChange = (nextMode: CustomerPortalFieldMode) => {
    const nextValue: CustomerPortalFieldPolicy = { ...value, priority: nextMode };
    if (supportsPriorityControls && nextMode !== 'hidden' && !priorityOff) {
      const currentEffective = resolveEffectivePortalPriorities(eventPriorityMode, value.allowedPriorities);
      if (currentEffective.length === 0) {
        nextValue.allowedPriorities = [...allowedPrioritiesForEventMode(eventPriorityMode)];
      }
    }
    onChange(nextValue);
  };

  return (
    <div className="portal-page__policy-editor" data-compact={compact || undefined} data-readonly={readOnly || undefined}>
      <div className="portal-page__subblock-head">
        <div>
          <strong>字段与操作规则</strong>
          <p className="portal-page__hint">控制客户在可编辑模式下可执行的操作与表单可见／必填字段。</p>
        </div>
        <span className="portal-page__fixed-pill">商品名称、需求数量维持必填</span>
      </div>

      {readOnly && (
        <p className="portal-page__readonly-note" role="note">
          当前权限为「只读查看」，以下规则会在切换为「可编辑需求」时生效，仍可预先配置。
        </p>
      )}

      <div className="portal-page__policy-rows">
        <label className="portal-page__policy-row portal-page__policy-row--switch"
          data-checked={value.allowAdd || undefined}>
          <span className="portal-page__policy-row-text">
            <strong>允许客户新增需求</strong>
            <small>关闭后客户页面将隐藏新增入口，仅可查看或修改既有需求。</small>
          </span>
          <span className="portal-page__toggle">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.allowAdd}
              onChange={event => onChange({ ...value, allowAdd: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
        </label>

        <label className="portal-page__policy-row portal-page__policy-row--switch"
          data-checked={value.allowRemove || undefined}>
          <span className="portal-page__policy-row-text">
            <strong>允许客户撤回需求</strong>
            <small>关闭后客户不能自行撤回需求，仍可修改尚未锁定的需求。</small>
          </span>
          <span className="portal-page__toggle">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.allowRemove}
              onChange={event => onChange({ ...value, allowRemove: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
        </label>

        {onShowProductQuickPresetsChange && (
          <label
            className="portal-page__policy-row portal-page__policy-row--switch"
            htmlFor={`${idPrefix}-show-product-quick-presets`}
            data-checked={showProductQuickPresets || undefined}
            data-disabled-soft={showProductQuickPresetsDisabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>向客户显示商品名快捷输入按钮</strong>
              <small>
                {showProductQuickPresetsDisabled
                  ? '当前数据库尚未升级此开关，待迁移生效后可保存调整（默认开启）。'
                  : '开启后客户填单时可使用本团队配置的商品名快捷输入按钮（不包含管理设置入口）；关闭后仅显示普通输入框。'}
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-show-product-quick-presets`}
                type="checkbox"
                disabled={disabled || showProductQuickPresetsDisabled}
                checked={showProductQuickPresets}
                onChange={event => onShowProductQuickPresetsChange(event.currentTarget.checked)}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>
        )}

        {CONFIGURABLE_FIELDS.map(field => {
          if (field.key === 'priority' && priorityOff) return null;
          const mode = value[field.key];
          const labelId = `${idPrefix}-field-${field.key}`;
          const description =
            field.key === 'priority' ? PRIORITY_FIELD_DESCRIPTIONS[eventPriorityMode] : field.description;
          const onModeChange = (nextMode: CustomerPortalFieldMode) => {
            if (field.key === 'priority') {
              handlePriorityModeChange(nextMode);
              return;
            }
            onChange({ ...value, [field.key]: nextMode });
          };
          const showPriorityTiers = supportsPriorityControls && field.key === 'priority' && !priorityOff && mode !== 'hidden';
          const lastActive = effectiveSet.size <= 1;
          return (
            <Fragment key={field.key}>
              <div className="portal-page__policy-row" data-mode={mode}>
                <div className="portal-page__policy-row-text">
                  <strong id={labelId}>{field.label}</strong>
                  <small>{description}</small>
                </div>
                <SegmentedControl<CustomerPortalFieldMode>
                  aria-labelledby={labelId}
                  size="sm"
                  scene="crisp"
                  disabled={disabled}
                  value={mode}
                  onValueChange={onModeChange}
                >
                  {(['hidden', 'optional', 'required'] as CustomerPortalFieldMode[]).map(option => (
                    <SegmentedControlItem key={option} value={option}>
                      {fieldModeLabels[option]}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              {showPriorityTiers && (
                <div className="portal-page__policy-row portal-page__policy-row--tiers" data-mode={mode}>
                  <div className="portal-page__priority-tiers-head">
                    <span className="portal-page__priority-tiers-label">可用优先级档位</span>
                    {eventPriorityMode === 'five_tier' && (
                      <div className="portal-page__priority-quick">
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesThreeTier || undefined}
                          aria-pressed={matchesThreeTier}
                          disabled={disabled}
                          onClick={() => applyAllowed(THREE_TIER_PRIORITIES)}
                        >
                          3 档
                        </button>
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesFullDefault || undefined}
                          aria-pressed={matchesFullDefault}
                          disabled={disabled}
                          onClick={() => applyAllowed(FIVE_TIER_PRIORITIES)}
                        >
                          5 档
                        </button>
                      </div>
                    )}
                    {eventPriorityMode === 'three_tier' && !matchesFullDefault && (
                      <div className="portal-page__priority-quick">
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesFullDefault || undefined}
                          aria-pressed={matchesFullDefault}
                          disabled={disabled}
                          onClick={() => applyAllowed(THREE_TIER_PRIORITIES)}
                        >
                          3 档全开
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="portal-page__priority-tiers" role="group" aria-label="可用优先级档位">
                    {tierSet.map(tier => {
                      const active = effectiveSet.has(tier);
                      const lockedActive = active && lastActive;
                      return (
                        <button
                          key={tier}
                          type="button"
                          className="portal-page__priority-tier"
                          data-tier={tier}
                          aria-pressed={active}
                          aria-disabled={lockedActive || undefined}
                          disabled={disabled}
                          title={lockedActive ? '至少保留 1 个可用档位' : undefined}
                          onClick={() => toggleTier(tier)}
                        >
                          {priorityDisplay.resolveLabel(tier, { mode: eventPriorityMode })}
                        </button>
                      );
                    })}
                  </div>
                  {lastActive && (
                    <small className="portal-page__priority-tiers-hint">至少保留 1 个可用档位</small>
                  )}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>

      <small className="portal-page__hint">
        设为「关闭」时客户表单隐藏该字段且服务端拒绝写入；设为「必填」时客户新增或编辑需求必须填写。
      </small>

      <div className="portal-page__ai-section" data-add-disabled={aiState.inactiveBecauseAllowAddOff || undefined}>
        <div className="portal-page__subblock-head">
          <div>
            <strong className="portal-page__ai-section-title">
              <Sparkles size={14} aria-hidden="true" />
              <span>AI 识别填单与品书图补录</span>
            </strong>
            <p className="portal-page__hint">
              控制客户是否可通过 X 推文或品书图自动识别填单，以及是否允许为无图摊位补录品书原图。
            </p>
          </div>
          <span
            className="portal-page__ai-status-pill"
            data-state={aiState.aiAutofillEnabled ? 'on' : 'off'}
          >
            {aiState.aiAutofillEnabled
              ? (aiState.allModelsSelected ? 'AI 已开启 · 全部模型' : `AI 已开启 · ${aiState.selectedModels.length} 个模型`)
              : 'AI 已关闭'}
          </span>
        </div>

        {aiState.inactiveBecauseAllowAddOff && (
          <p className="portal-page__readonly-note portal-page__ai-add-note" role="note">
            当前已关闭「允许客户新增需求」，以下 AI 与品书图规则仅在开放新增后生效，仍可预先配置。
          </p>
        )}

        <div className="portal-page__policy-rows">
          <label
            className="portal-page__policy-row portal-page__policy-row--switch"
            htmlFor={`${idPrefix}-ai-autofill-enabled`}
            data-checked={aiState.aiAutofillEnabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>允许客户使用 AI 识别填单</strong>
              <small>
                开启后客户可粘贴 X 推文链接或品书图自动识别填单（受团队 AI 月度额度与实际配置密钥约束；若关闭「允许客户新增需求」或取消全部模型则自动停用）。
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-ai-autofill-enabled`}
                type="checkbox"
                disabled={disabled}
                checked={aiState.aiAutofillEnabled}
                onChange={event => onChange(setPortalAiAutofillEnabled(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>

          <div
            className="portal-page__policy-row portal-page__policy-row--tiers portal-page__policy-row--ai-models"
            data-ai-off={!aiState.aiAutofillEnabled || undefined}
          >
            <div className="portal-page__priority-tiers-head">
              <span className="portal-page__priority-tiers-label" id={`${idPrefix}-ai-models-label`}>
                开放给客户的 AI 模型
              </span>
              {!aiState.allModelsSelected && (
                <div className="portal-page__priority-quick">
                  <button
                    type="button"
                    className="portal-page__priority-quick-pill"
                    disabled={disabled}
                    onClick={() => onChange(selectAllPortalAiModels(value))}
                  >
                    全选
                  </button>
                </div>
              )}
            </div>

            <div
              className="portal-page__priority-tiers portal-page__ai-models"
              role="group"
              aria-labelledby={`${idPrefix}-ai-models-label`}
            >
              {TWEET_AI_MODELS.map(modelId => {
                const active = aiState.selectedModelSet.has(modelId);
                return (
                  <button
                    key={modelId}
                    type="button"
                    className="portal-page__priority-tier portal-page__ai-model-chip"
                    data-model={modelId}
                    aria-pressed={active}
                    disabled={disabled}
                    onClick={() => onChange(togglePortalAiModel(value, modelId))}
                  >
                    {active && <Check size={12} className="portal-page__ai-model-check" aria-hidden="true" />}
                    <span>{TWEET_AI_MODEL_LABELS[modelId]}</span>
                  </button>
                );
              })}
            </div>

            {aiState.noModelsSelected && (
              <p className="portal-page__ai-empty-warn" role="status">
                未选择任何模型，等同关闭此链接的 AI 填单
              </p>
            )}
            <small className="portal-page__priority-tiers-hint">
              实际向客户展示时仅显示团队已授权且已配置密钥的模型；仅 1 个可用时自动锁定免选。
            </small>
          </div>

          <label
            className="portal-page__policy-row portal-page__policy-row--switch portal-page__policy-row--ai-vision"
            htmlFor={`${idPrefix}-ai-vision`}
            data-checked={(aiState.aiAutofillEnabled && aiState.allowAiVision) || undefined}
            data-disabled-soft={aiState.visionControlDisabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>允许连同品书图视觉识别</strong>
              <small>关闭后仅解析推文文字，不向 AI 传输品书图片。</small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-ai-vision`}
                type="checkbox"
                disabled={disabled || aiState.visionControlDisabled}
                checked={aiState.allowAiVision}
                onChange={event => onChange(setPortalAiVisionAllowed(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>

          <label
            className="portal-page__policy-row portal-page__policy-row--switch portal-page__policy-row--catalog-upload"
            htmlFor={`${idPrefix}-catalog-upload`}
            data-checked={aiState.allowCatalogImageUpload || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>允许客户补空品书图</strong>
              <small>
                开启后，当目标摊位尚无品书图（0 张）时，允许客户补传品书原图；已有品书图时自动跳过，绝不覆盖或重复追加。
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-catalog-upload`}
                type="checkbox"
                disabled={disabled}
                checked={aiState.allowCatalogImageUpload}
                onChange={event => onChange(setPortalCatalogImageUploadAllowed(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}
