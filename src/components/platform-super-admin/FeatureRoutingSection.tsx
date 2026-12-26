import './feature-routing.css';
import { type ReactNode, useId } from 'react';
import { Bot, Globe, Lock, type LucideIcon, Map as MapIcon, RotateCcw, ScanSearch } from 'lucide-react';
import { PLATFORM_AI_FEATURES, PLATFORM_AI_FEATURE_META, PLATFORM_AI_MODEL_META } from '../../lib/platform-super-admin.ts';
import { Button } from '../../ui/index.ts';
import { type FeatureId, PRESETS, channelLabel, describeOrder, effectiveDraftOrder, effectiveFeatureDraft, featureFieldKey, findPreset, isPresetKey } from './model.ts';
import { Badge, BTN_GHOST, BTN_SM } from './primitives.tsx';
import type { RoutingWorkbenchModel } from './use-routing-workbench.ts';

const FEATURE_ICONS: Record<FeatureId, LucideIcon> = {
  copilot: Bot,
  catalog_finder_vision: ScanSearch,
  catalog_finder_grounding: Globe,
  map_ai_draft: MapIcon,
};

const NOT_APPLICABLE = '仅直连，不适用';

function LockedField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="psa-field">
      <span className="psa-field__label">{label}</span>
      <span className="psa-feature__locked">
        <Lock size={12} aria-hidden="true" />
        <span>{children}</span>
      </span>
    </div>
  );
}

function ModelNameField({ id, label, value, placeholder, hint, error, disabled, onChange, onBlur }: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  hint: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  return (
    <div className="psa-field">
      <label className="psa-field__label" htmlFor={id}>{label}</label>
      <input
        id={id}
        className="psa-input ui-mono"
        type="text"
        spellCheck={false}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-help`}
        onChange={event => onChange(event.target.value)}
        onBlur={onBlur}
      />
      {error
        ? <span id={`${id}-help`} className="psa-field__error" role="alert">{error}</span>
        : <span id={`${id}-help`} className="psa-field__hint">{hint}</span>}
    </div>
  );
}

function FeatureCard({ fid, routing }: { fid: FeatureId; routing: RoutingWorkbenchModel }) {
  const uid = useId();
  const { draft, probe, saving, fieldErrors } = routing;
  if (!draft) return null;

  const meta = PLATFORM_AI_FEATURE_META[fid];
  const feat = draft.featureOverrides[fid];
  const eff = effectiveFeatureDraft(draft, fid);
  const slotMeta = PLATFORM_AI_MODEL_META[eff.modelId];
  const slotOverride = draft.overrides[eff.modelId];
  const Icon = FEATURE_ICONS[fid];

  const live = probe?.available ? probe.features?.find(item => item.id === fid) : undefined;
  const liveModel = live?.activeChannel
    ? (live.activeChannel === 'direct' ? live.effectiveDirectModel : live.effectiveTokenRouterModel)
    : null;

  const canPickModel = meta.allowedModelIds.length > 1;
  const disabledSuffix = (enabled: boolean) => (enabled ? '' : '（全局已停用）');
  const orderValue = findPreset(feat.channelOrder ?? undefined)?.key ?? 'inherit';
  const directPlaceholder = meta.defaultDirectPlaceholder ?? (slotOverride.direct.trim() || slotMeta.defaultDirectModel);
  const tokenRouterPlaceholder = eff.supportsTokenRouter
    ? slotOverride.tokenRouter.trim() || slotMeta.defaultTokenRouterModel || NOT_APPLICABLE
    : NOT_APPLICABLE;

  let status: ReactNode;
  if (!eff.enabled) {
    status = <Badge tone="danger">基础槽位已全局停用</Badge>;
  } else if (live) {
    status = !live.enabled ? (
      <>
        <Badge tone="warn">实时状态 · 基础槽位已停用</Badge>
        <span className="psa-feature__route">草稿路由 <strong>{slotMeta.label} · {describeOrder(eff.effectiveOrder)}</strong></span>
      </>
    ) : (
      <>
        {live.activeChannel
          ? <Badge tone="accent">实时主通道 · {channelLabel(live.activeChannel)}</Badge>
          : <Badge tone="danger">无可用通道</Badge>}
        {liveModel ? <Badge title={liveModel}>实时模型 · <span className="ui-mono">{liveModel}</span></Badge> : null}
        {/* The probe reports the saved config, so the draft route is shown alongside it. */}
        <span className="psa-feature__route">草稿路由 <strong>{slotMeta.label} · {describeOrder(eff.effectiveOrder)}</strong></span>
      </>
    );
  } else {
    status = (
      <>
        <Badge>当前槽位 · {slotMeta.label}</Badge>
        <Badge tone={eff.effectiveOrder.length > 0 ? 'neutral' : 'danger'}>路由 · {describeOrder(eff.effectiveOrder)}</Badge>
        {eff.hasOverride ? <Badge tone="info">已覆写</Badge> : <Badge tone="neutral">继承全局</Badge>}
      </>
    );
  }

  return (
    <li className="psa-feature" data-overridden={eff.hasOverride ? 'true' : 'false'}>
      <div className="psa-feature__head">
        <span className="psa-feature__icon" aria-hidden="true"><Icon size={17} /></span>
        <div className="psa-feature__identity">
          <div className="psa-feature__name-row">
            <strong className="psa-feature__name">{meta.label}</strong>
            <span className="psa-feature__badge ui-mono">{meta.badge}</span>
          </div>
          <p className="psa-feature__desc">{meta.description}</p>
        </div>
        {eff.hasOverride ? (
          <Button
            type="button"
            variant={BTN_GHOST}
            size={BTN_SM}
            className="psa-feature__reset"
            aria-label={`恢复继承：${meta.label}`}
            disabled={saving}
            onClick={() => routing.clearFeatureOverride(fid)}
          >
            <RotateCcw size={13} aria-hidden="true" />
            恢复继承
          </Button>
        ) : null}
      </div>

      <div className="psa-feature__status">{status}</div>

      <div className="psa-feature__fields">
        {canPickModel ? (
          <div className="psa-field">
            <label className="psa-field__label" htmlFor={`${uid}-model`}>基础模型槽位</label>
            <select
              id={`${uid}-model`}
              className="psa-select"
              value={feat.modelId}
              disabled={saving}
              aria-describedby={eff.enabled ? undefined : `${uid}-model-help`}
              onChange={event => {
                const value = event.target.value;
                routing.setFeatureModel(fid, meta.allowedModelIds.find(id => id === value) ?? 'inherit');
              }}
            >
              <option value="inherit">
                跟随默认（{PLATFORM_AI_MODEL_META[meta.defaultModelId].label}）{disabledSuffix(draft.enabledModels.includes(meta.defaultModelId))}
              </option>
              {meta.allowedModelIds.map(id => (
                <option key={id} value={id}>
                  {PLATFORM_AI_MODEL_META[id].label}{disabledSuffix(draft.enabledModels.includes(id))}
                </option>
              ))}
            </select>
            {eff.enabled ? null : (
              <span id={`${uid}-model-help`} className="psa-field__hint psa-field__hint--warn">
                请先在上方启用该槽位，或改选其他槽位。
              </span>
            )}
          </div>
        ) : <LockedField label="基础模型槽位">固定使用 Gemini 槽位</LockedField>}

        {meta.supportsChannelOrder ? (
          <div className="psa-field">
            <label className="psa-field__label" htmlFor={`${uid}-order`}>通道优先级</label>
            <select
              id={`${uid}-order`}
              className="psa-select"
              value={orderValue}
              disabled={saving}
              aria-describedby={eff.supportsTokenRouter ? undefined : `${uid}-order-help`}
              onChange={event => {
                const value = event.target.value;
                routing.setFeatureChannelOrder(fid, isPresetKey(value) ? value : 'inherit');
              }}
            >
              <option value="inherit">跟随槽位默认（{describeOrder(effectiveDraftOrder(draft, eff.modelId))}）</option>
              {PRESETS.map(preset => {
                const unsupported = !eff.supportsTokenRouter && preset.order.includes('tokenrouter');
                const trOnly = preset.key === 'tokenrouter_only';
                const suffix = unsupported ? (trOnly ? '（不支持 TokenRouter）' : '（TokenRouter 段将跳过）') : '';
                return (
                  <option key={preset.key} value={preset.key} disabled={unsupported && trOnly && orderValue !== preset.key}>
                    {preset.shortLabel}{suffix}
                  </option>
                );
              })}
            </select>
            {eff.supportsTokenRouter ? null : orderValue === 'tokenrouter_only' ? (
              <span id={`${uid}-order-help`} className="psa-field__hint psa-field__hint--warn">
                当前已选“仅 TokenRouter”，但该槽位不支持 TokenRouter，保存时将自动回退为直连。
              </span>
            ) : (
              <span id={`${uid}-order-help`} className="psa-field__hint">该槽位不支持 TokenRouter，仅走直连。</span>
            )}
          </div>
        ) : <LockedField label="通道优先级">仅 Google 官方直连（Grounding 专用）</LockedField>}

        <ModelNameField
          id={`${uid}-direct`}
          label="直连专用模型覆盖"
          value={feat.direct}
          placeholder={directPlaceholder}
          hint={meta.defaultDirectPlaceholder ? '留空使用环境变量或该功能默认模型，不继承槽位模型' : '留空继承槽位的直连模型'}
          error={fieldErrors[featureFieldKey(fid, 'direct')]}
          disabled={saving}
          onChange={value => routing.setFeatureOverride(fid, 'direct', value)}
          onBlur={() => routing.validateFeatureField(fid, 'direct')}
        />
        <ModelNameField
          id={`${uid}-tr`}
          label="TokenRouter 专用模型覆盖"
          value={eff.supportsTokenRouter ? feat.tokenRouter : ''}
          placeholder={tokenRouterPlaceholder}
          hint={eff.supportsTokenRouter ? '留空继承槽位的 TokenRouter 模型' : '当前仅走直连，TokenRouter 覆盖不可用。'}
          error={fieldErrors[featureFieldKey(fid, 'tokenRouter')]}
          disabled={saving || !eff.supportsTokenRouter}
          onChange={value => routing.setFeatureOverride(fid, 'tokenRouter', value)}
          onBlur={() => routing.validateFeatureField(fid, 'tokenRouter')}
        />
      </div>
    </li>
  );
}

export function FeatureRoutingSection({ routing }: { routing: RoutingWorkbenchModel }) {
  const { draft } = routing;
  if (!draft) return null;
  const overriddenCount = PLATFORM_AI_FEATURES.filter(fid => effectiveFeatureDraft(draft, fid).hasOverride).length;

  return (
    <section className="psa-section" aria-labelledby="psa-features-title">
      <div className="psa-section__head">
        <div className="psa-feature-intro">
          <h2 id="psa-features-title" className="psa-section__title">按功能指定模型与通道</h2>
          <p className="psa-section__hint">
            为 AI 助手（Copilot）、AI 批量找图（视觉核验 / Google 搜索）与 AI 地图识别单独指定槽位或模型；留空时自动继承上方对应槽位配置。
          </p>
        </div>
        <span className="psa-section__meta">
          已单独配置 <span className="ui-num">{overriddenCount} / {PLATFORM_AI_FEATURES.length}</span>
        </span>
      </div>
      <ul className="psa-feature-list">
        {PLATFORM_AI_FEATURES.map(fid => <FeatureCard key={fid} fid={fid} routing={routing} />)}
      </ul>
    </section>
  );
}
