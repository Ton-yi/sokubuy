import { type ReactNode, type KeyboardEvent, useId } from 'react';
import { RefreshCw, ShieldCheck, ShieldAlert, Info, KeyRound, ArrowUp, ArrowDown, Eye, Power, Check, RotateCcw, Save } from 'lucide-react';
import { PLATFORM_AI_MODEL_META, type PlatformSlotReadiness } from '../../lib/platform-super-admin.ts';
import { Button } from '../../ui/index.ts';
import { FeatureRoutingSection } from './FeatureRoutingSection.tsx';
import { shortId, formatDateTime, type Channel, type PresetKey, findPreset, PRESETS, type ModelId, directReadiness, tokenRouterReadiness, effectiveDraftOrder, channelLabel, fieldKey, describeOrder, isPresetKey } from './model.ts';
import { Badge, BTN_SECONDARY, BTN_SM, cx, BTN_GHOST, Banner, Switch, BTN_PRIMARY } from './primitives.tsx';
import type { RoutingWorkbenchModel } from './use-routing-workbench.ts';

/* ==========================================================================
   Header
   ========================================================================== */

export function PanelHeader({
  titleId,
  routing,
  refreshing,
  onRefresh,
  userId,
}: {
  titleId: string;
  routing: RoutingWorkbenchModel;
  refreshing: boolean;
  onRefresh: () => void;
  userId: string;
}) {
  const { remote, probe, probeLoading, dirty } = routing;

  let probeBadge: ReactNode;
  if (probeLoading && !probe) {
    probeBadge = <Badge tone="neutral" icon={<RefreshCw size={12} className="psa-spin" aria-hidden="true" />}>通道探测中</Badge>;
  } else if (!probe) {
    probeBadge = <Badge tone="neutral">通道未探测</Badge>;
  } else if (probe.available) {
    probeBadge = <Badge tone="ok" icon={<ShieldCheck size={12} aria-hidden="true" />}>通道探测在线</Badge>;
  } else {
    probeBadge = <Badge tone="warn" icon={<ShieldAlert size={12} aria-hidden="true" />} title={probe.reason}>通道探测未就绪</Badge>;
  }

  const updatedBy = remote?.updatedBy
    ? (remote.updatedBy === userId ? '你' : shortId(remote.updatedBy))
    : null;

  return (
    <header className="psa-header">
      <div className="psa-header__titles">
        <span className="psa-eyebrow">
          <ShieldCheck size={13} aria-hidden="true" />
          平台治理
        </span>
        <h1 id={titleId} className="psa-title">平台超管控制台</h1>
        <p className="psa-lede">
          仅后端授权的平台超管可见。全局 AI 路由与团队配额治理均带版本乐观锁，提交时校验版本，防止多人相互覆盖。
        </p>
      </div>
      <div className="psa-header__aside">
        <dl className="psa-overview">
          <div className="psa-overview__item">
            <dt>全局生效版本</dt>
            <dd className="ui-num psa-overview__version">{remote ? `v${remote.version}` : '—'}</dd>
          </div>
          <div className="psa-overview__item">
            <dt>最近更新</dt>
            <dd className="ui-num">
              {remote ? formatDateTime(remote.updatedAt) : '—'}
              {updatedBy ? <span className="psa-overview__by">· {updatedBy}</span> : null}
            </dd>
          </div>
        </dl>
        <div className="psa-header__badges">
          {probeBadge}
          {dirty ? <Badge tone="warn">路由草稿未保存</Badge> : null}
        </div>
        <Button
          type="button"
          variant={BTN_SECONDARY}
          size={BTN_SM}
          onClick={onRefresh}
          disabled={refreshing}
          title="重新读取全局配置、通道探测与团队列表（不会覆盖未保存的路由草稿）"
        >
          <RefreshCw size={14} className={cx(refreshing && 'psa-spin')} aria-hidden="true" />
          刷新
        </Button>
      </div>
    </header>
  );
}

/* ==========================================================================
   Routing workbench
   ========================================================================== */

export function ProbeStrip({ routing }: { routing: RoutingWorkbenchModel }) {
  const { probe, probeLoading, refreshProbe } = routing;
  const retry = (
    <Button
      type="button"
      variant={BTN_GHOST}
      size={BTN_SM}
      onClick={() => void refreshProbe()}
      disabled={probeLoading}
    >
      <RefreshCw size={13} className={cx(probeLoading && 'psa-spin')} aria-hidden="true" />
      重新探测
    </Button>
  );

  if (!probe) {
    return (
      <Banner tone="neutral" icon={<RefreshCw size={15} className="psa-spin" />}>
        正在探测边缘函数的通道就绪状态…
      </Banner>
    );
  }

  if (!probe.available) {
    return (
      <Banner tone="info" icon={<Info size={15} />} title="通道探测未就绪" actions={retry}>
        {probe.reason} 数据库中的路由配置仍可正常读取、编辑与保存。
      </Banner>
    );
  }

  const enabledSlots = probe.slots.filter(slot => slot.enabled);
  const readySlots = enabledSlots.filter(slot => slot.activeChannel !== null);

  return (
    <div className="psa-probe">
      <div className="psa-probe__main">
        <span className="psa-probe__label">
          <KeyRound size={14} aria-hidden="true" />
          TokenRouter 全局密钥
        </span>
        <Badge tone={probe.tokenRouterKeyConfigured ? 'ok' : 'warn'}>
          {probe.tokenRouterKeyConfigured ? '已配置' : '未配置'}
        </Badge>
        <span className="psa-probe__divider" aria-hidden="true" />
        <span className="psa-probe__label">已启用槽位可路由</span>
        <Badge tone={readySlots.length === enabledSlots.length ? 'ok' : 'warn'}>
          <span className="ui-num">{readySlots.length} / {enabledSlots.length}</span>
        </Badge>
      </div>
      <div className="psa-probe__aside">
        <span className="psa-probe__hint">仅返回布尔就绪状态，不含任何密钥内容</span>
        {retry}
      </div>
    </div>
  );
}

export function PresetPicker({
  value,
  disabled,
  onChange,
}: {
  value: readonly Channel[];
  disabled: boolean;
  onChange: (key: PresetKey) => void;
}) {
  const selected = findPreset(value)?.key;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let delta = 0;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') delta = 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') delta = -1;
    else return;
    event.preventDefault();
    const nextIndex = (index + delta + PRESETS.length) % PRESETS.length;
    const next = PRESETS[nextIndex];
    if (!next) return;
    onChange(next.key);
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons?.[nextIndex]?.focus();
  };

  return (
    <div className="psa-preset-grid" role="radiogroup" aria-label="全局默认通道优先级">
      {PRESETS.map((preset, index) => {
        const checked = preset.key === selected;
        return (
          <button
            key={preset.key}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked || (!selected && index === 0) ? 0 : -1}
            className="psa-preset"
            data-checked={checked ? 'true' : 'false'}
            disabled={disabled}
            onClick={() => onChange(preset.key)}
            onKeyDown={event => onKeyDown(event, index)}
          >
            <span className="psa-preset__radio" aria-hidden="true" />
            <span className="psa-preset__text">
              <strong className="psa-preset__title">{preset.shortLabel}</strong>
              <small className="psa-preset__desc">{preset.label}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function SlotCard({
  id,
  index,
  total,
  routing,
}: {
  id: ModelId;
  index: number;
  total: number;
  routing: RoutingWorkbenchModel;
}) {
  const uid = useId();
  const { draft, probe, saving, fieldErrors } = routing;
  if (!draft) return null;

  const meta = PLATFORM_AI_MODEL_META[id];
  const enabled = draft.enabledModels.includes(id);
  const slotProbe: PlatformSlotReadiness | undefined = probe && probe.available
    ? probe.slots.find(slot => slot.id === id)
    : undefined;
  const directState = directReadiness(slotProbe?.direct);
  const tokenRouterState = tokenRouterReadiness(slotProbe?.tokenrouter, meta.supportsTokenRouter);

  const overrideOrder = draft.channelOrderByModel[id];
  const overridePreset = findPreset(overrideOrder);
  const selectValue = overridePreset?.key ?? 'inherit';
  const effectiveOrder = effectiveDraftOrder(draft, id);
  const defaultPreset = findPreset(draft.defaultChannelOrder);

  let activeBadge: ReactNode;
  if (probe && probe.available && slotProbe) {
    activeBadge = slotProbe.activeChannel
      ? <Badge tone="accent">实时主通道 · {channelLabel(slotProbe.activeChannel)}</Badge>
      : <Badge tone={slotProbe.enabled ? 'danger' : 'neutral'}>实时主通道 · 无可用</Badge>;
  } else {
    const primary = effectiveOrder[0];
    activeBadge = primary
      ? <Badge tone="neutral" title="通道探测未就绪，按草稿配置推算">预期主通道 · {channelLabel(primary)}</Badge>
      : <Badge tone="danger">无可用通道</Badge>;
  }

  const directKey = fieldKey(id, 'direct');
  const tokenRouterKey = fieldKey(id, 'tokenRouter');
  const directError: string | undefined = fieldErrors[directKey];
  const tokenRouterError: string | undefined = fieldErrors[tokenRouterKey];

  return (
    <li className="psa-slot" data-enabled={enabled ? 'true' : 'false'}>
      <div className="psa-slot__rank">
        <span className="psa-slot__index ui-num">#{index + 1}</span>
        <div className="psa-slot__moves">
          <Button
            type="button"
            variant={BTN_GHOST}
            size={BTN_SM}
            aria-label={`将 ${meta.label} 上移`}
            title="上移"
            disabled={saving || index === 0}
            onClick={() => routing.moveModel(id, -1)}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant={BTN_GHOST}
            size={BTN_SM}
            aria-label={`将 ${meta.label} 下移`}
            title="下移"
            disabled={saving || index === total - 1}
            onClick={() => routing.moveModel(id, 1)}
          >
            <ArrowDown size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="psa-slot__main">
        <div className="psa-slot__head">
          <div className="psa-slot__identity">
            <div className="psa-slot__name-row">
              <strong className="psa-slot__name">{meta.label}</strong>
              <span className="psa-slot__id ui-mono">{id}</span>
              {meta.supportsVision ? (
                <Badge tone="neutral" icon={<Eye size={11} aria-hidden="true" />}>视觉</Badge>
              ) : null}
            </div>
            <p className="psa-slot__hint">{meta.providerHint}</p>
          </div>
          <div className="psa-slot__toggle">
            <span className="psa-slot__toggle-label" data-on={enabled ? 'true' : 'false'}>
              {enabled ? '全局启用' : '全局停用'}
            </span>
            <Switch
              checked={enabled}
              label={`${meta.label} 全局启用`}
              disabled={saving}
              onChange={() => routing.toggleEnabled(id)}
            />
          </div>
        </div>

        <div className="psa-slot__badges">
          <Badge tone={directState.tone} title={slotProbe?.direct.effectiveModel ?? undefined}>直连 · {directState.label}</Badge>
          <Badge tone={tokenRouterState.tone} title={slotProbe?.tokenrouter.effectiveModel ?? undefined}>
            TokenRouter · {tokenRouterState.label}
          </Badge>
          {activeBadge}
          {routing.base?.version === 1 && slotProbe && (
            <span className="psa-slot__route">部署顺序 <span className="psa-slot__route-value">{describeOrder(slotProbe.effectiveChannelOrder)}</span></span>
          )}
          <span className="psa-slot__route">
            草稿路由 <span className="psa-slot__route-value">{describeOrder(effectiveOrder)}</span>
            {overrideOrder ? <span className="psa-slot__route-tag">单独覆写</span> : null}
          </span>
        </div>

        <div className="psa-slot__fields">
          <label className="psa-field" htmlFor={`${uid}-order`}>
            <span className="psa-field__label">通道优先级</span>
            <select
              id={`${uid}-order`}
              className="psa-select"
              value={selectValue}
              disabled={saving}
              onChange={event => {
                const value = event.target.value;
                routing.setChannelOverride(id, isPresetKey(value) ? value : 'inherit');
              }}
            >
              <option value="inherit">
                跟随全局默认（{defaultPreset?.shortLabel ?? describeOrder(draft.defaultChannelOrder)}）
              </option>
              {PRESETS.map(preset => {
                const usesTokenRouter = preset.order.includes('tokenrouter');
                const unsupported = !meta.supportsTokenRouter && usesTokenRouter;
                const suffix = unsupported
                  ? (preset.key === 'tokenrouter_only' ? '（不支持 TokenRouter）' : '（TokenRouter 段将跳过）')
                  : '';
                return (
                  <option
                    key={preset.key}
                    value={preset.key}
                    disabled={!meta.supportsTokenRouter && preset.key === 'tokenrouter_only' && selectValue !== preset.key}
                  >
                    {preset.shortLabel}{suffix}
                  </option>
                );
              })}
            </select>
            {!meta.supportsTokenRouter ? (
              <span className="psa-field__hint">该模型不支持 TokenRouter，仅走直连。</span>
            ) : null}
          </label>

          <label className="psa-field" htmlFor={`${uid}-direct`}>
            <span className="psa-field__label">直连模型覆盖</span>
            <input
              id={`${uid}-direct`}
              className="psa-input ui-mono"
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={draft.overrides[id].direct}
              placeholder={meta.defaultDirectModel}
              disabled={saving}
              aria-invalid={directError ? true : undefined}
              aria-describedby={`${uid}-direct-help`}
              onChange={event => routing.setOverride(id, 'direct', event.target.value)}
              onBlur={() => routing.validateField(id, 'direct')}
            />
            {directError ? (
              <span id={`${uid}-direct-help`} className="psa-field__error" role="alert">{directError}</span>
            ) : (
              <span id={`${uid}-direct-help`} className="psa-field__hint">
                留空使用环境变量或默认模型
                {slotProbe?.direct.effectiveModel
                  ? <>（实时：<span className="ui-mono">{slotProbe.direct.effectiveModel}</span>）</>
                  : null}
              </span>
            )}
          </label>

          <label className="psa-field" htmlFor={`${uid}-tr`}>
            <span className="psa-field__label">TokenRouter 模型覆盖</span>
            <input
              id={`${uid}-tr`}
              className="psa-input ui-mono"
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={meta.supportsTokenRouter ? draft.overrides[id].tokenRouter : ''}
              placeholder={meta.defaultTokenRouterModel ?? '仅直连，不适用'}
              disabled={saving || !meta.supportsTokenRouter}
              aria-invalid={tokenRouterError ? true : undefined}
              aria-describedby={`${uid}-tr-help`}
              onChange={event => routing.setOverride(id, 'tokenRouter', event.target.value)}
              onBlur={() => routing.validateField(id, 'tokenRouter')}
            />
            {tokenRouterError ? (
              <span id={`${uid}-tr-help`} className="psa-field__error" role="alert">{tokenRouterError}</span>
            ) : (
              <span id={`${uid}-tr-help`} className="psa-field__hint">
                {meta.supportsTokenRouter ? (
                  <>
                    留空使用环境变量或默认模型
                    {slotProbe?.tokenrouter.effectiveModel
                      ? <>（实时：<span className="ui-mono">{slotProbe.tokenrouter.effectiveModel}</span>）</>
                      : null}
                  </>
                ) : '该槽位仅直连，TokenRouter 覆盖不可用。'}
              </span>
            )}
          </label>
        </div>
      </div>
    </li>
  );
}

export function RoutingSkeleton() {
  return (
    <div className="psa-workbench" aria-busy="true" aria-label="正在载入全局 AI 通道配置">
      <div className="psa-skeleton psa-skeleton--strip" />
      <div className="psa-skeleton psa-skeleton--block" />
      <div className="psa-skeleton psa-skeleton--card" />
      <div className="psa-skeleton psa-skeleton--card" />
    </div>
  );
}

export function RoutingWorkbench({ routing }: { routing: RoutingWorkbenchModel }) {
  const { draft, base, remote, loadState, loadError, saving, conflict, dirty, remoteAhead } = routing;

  if (!draft || !base) {
    if (loadState === 'loading' || loadState === 'refreshing') return <RoutingSkeleton />;
    return (
      <div className="psa-workbench">
        <Banner
          tone="danger"
          icon={<ShieldAlert size={15} />}
          title="无法载入全局 AI 通道配置"
          live="assertive"
          actions={(
            <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={routing.reloadLatest}>
              <RefreshCw size={13} aria-hidden="true" />
              重试
            </Button>
          )}
        >
          {loadError ?? '请稍后重试。'}
        </Banner>
      </div>
    );
  }

  const noneEnabled = draft.enabledModels.length === 0;

  return (
    <div className="psa-workbench">
      <ProbeStrip routing={routing} />

      {loadError ? (
        <Banner tone="warn" icon={<ShieldAlert size={15} />} title="刷新失败">
          {loadError} 当前显示的是上次成功载入的配置。
        </Banner>
      ) : null}

      {conflict ? (
        <Banner
          tone="danger"
          icon={<ShieldAlert size={15} />}
          live="assertive"
          title="保存被拒绝：配置已被其他超管更新"
          actions={(
            <Button
              type="button"
              variant={BTN_PRIMARY}
              size={BTN_SM}
              onClick={routing.reloadLatest}
              disabled={loadState === 'refreshing' || loadState === 'loading'}
            >
              <RefreshCw
                size={13}
                className={cx((loadState === 'refreshing' || loadState === 'loading') && 'psa-spin')}
                aria-hidden="true"
              />
              重新载入最新配置
            </Button>
          )}
        >
          你的草稿基于 <span className="ui-num">v{base.version}</span>，远端已有更新版本。为避免静默覆盖，本次未写入。
          重新载入会用远端最新版本替换本地草稿，请记下需要的改动后再次调整。
        </Banner>
      ) : null}

      {!conflict && remoteAhead && remote ? (
        <Banner
          tone="warn"
          icon={<Info size={15} />}
          title={`远端已更新至 v${remote.version}`}
          actions={(
            <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={routing.adoptRemote} disabled={saving}>
              放弃草稿并载入 v{remote.version}
            </Button>
          )}
        >
          你的草稿仍基于 <span className="ui-num">v{base.version}</span>，直接保存会因版本冲突被拒绝。
        </Banner>
      ) : null}

      {noneEnabled ? (
        <Banner tone="warn" icon={<Power size={15} />} title="全部模型已停用">
          保存后将全局停用所有 AI 填单模型，各团队的 AI 填单请求都会被拒绝。可作为紧急总闸使用。
        </Banner>
      ) : null}

      <section className="psa-section" aria-labelledby="psa-default-order-title">
        <div className="psa-section__head">
          <div>
            <h2 id="psa-default-order-title" className="psa-section__title">全局默认通道优先级</h2>
            <p className="psa-section__hint">未单独覆写的槽位按此顺序尝试上游；不支持 TokenRouter 的槽位自动只走直连。</p>
            {base.version === 1 && <p className="psa-section__hint">首次保存前沿用部署环境的通道顺序，实际顺序见通道探测。</p>}
          </div>
        </div>
        <PresetPicker
          value={draft.defaultChannelOrder}
          disabled={saving}
          onChange={routing.setDefaultOrder}
        />
      </section>

      <section className="psa-section" aria-labelledby="psa-slots-title">
        <div className="psa-section__head">
          <div>
            <h2 id="psa-slots-title" className="psa-section__title">模型槽位治理</h2>
            <p className="psa-section__hint">
              序号即全局模型顺序。启用状态、单槽位通道顺序与模型名称覆盖在保存后对所有团队生效。
            </p>
          </div>
          <span className="psa-section__meta">
            已启用 <span className="ui-num">{draft.enabledModels.length} / {draft.modelOrder.length}</span>
          </span>
        </div>
        <ol className="psa-slot-list">
          {draft.modelOrder.map((id, index) => (
            <SlotCard key={id} id={id} index={index} total={draft.modelOrder.length} routing={routing} />
          ))}
        </ol>
      </section>

      <FeatureRoutingSection routing={routing} />

      <div className="psa-actionbar" data-dirty={dirty ? 'true' : 'false'}>
        <div className="psa-actionbar__status" aria-live="polite">
          {routing.saveError ? (
            <span className="psa-actionbar__error">
              <ShieldAlert size={14} aria-hidden="true" />
              {routing.saveError}
            </span>
          ) : routing.notice ? (
            <span className="psa-actionbar__ok">
              <Check size={14} aria-hidden="true" />
              {routing.notice}
            </span>
          ) : dirty ? (
            <span className="psa-actionbar__dirty">
              <span className="psa-dot" aria-hidden="true" />
              有未保存的变更（基于 <span className="ui-num">v{base.version}</span>）
            </span>
          ) : (
            <span className="psa-actionbar__clean">
              草稿与 <span className="ui-num">v{base.version}</span> 一致
            </span>
          )}
        </div>
        <div className="psa-actionbar__buttons">
          <Button
            type="button"
            variant={BTN_SECONDARY}
            size={BTN_SM}
            onClick={routing.resetDraft}
            disabled={!dirty || saving}
          >
            <RotateCcw size={14} aria-hidden="true" />
            还原草稿
          </Button>
          <Button
            type="button"
            variant={BTN_PRIMARY}
            size={BTN_SM}
            onClick={() => void routing.save()}
            disabled={(!dirty && base.version !== 1) || saving || conflict}
          >
            {saving
              ? <RefreshCw size={14} className="psa-spin" aria-hidden="true" />
              : <Save size={14} aria-hidden="true" />}
            {saving ? '保存中…' : '保存全局路由配置'}
          </Button>
        </div>
      </div>
    </div>
  );
}
