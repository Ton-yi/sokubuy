import { useId } from 'react';
import { Users, CalendarDays, ShieldAlert, RefreshCw, Info, Check, Gauge, Save } from 'lucide-react';
import { type PlatformAiSettings, PLATFORM_AI_MODELS, PLATFORM_AI_MODEL_META } from '../../lib/platform-super-admin.ts';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, Button, DialogFooter } from '../../ui/index.ts';
import { parseLimit, quotaDraftChanged, type ModelId, formatCount, QUOTA_LIMIT_PRESETS, formatYm } from './model.ts';
import { IdChip, Banner, BTN_PRIMARY, BTN_SM, cx, Switch, Badge, BTN_SECONDARY } from './primitives.tsx';
import type { QuotaWorkbenchModel } from './use-quota-workbench.ts';

/* ==========================================================================
   Quota editor dialog
   ========================================================================== */

export function QuotaEditorDialog({
  quota,
  globalSettings,
}: {
  quota: QuotaWorkbenchModel;
  globalSettings: PlatformAiSettings | null;
}) {
  const uid = useId();
  const { editor, editorSaving, editorRefetching, editorConflict } = quota;
  const open = editor?.open ?? false;
  const locked = editorSaving || editorRefetching;

  const limitValue = editor ? parseLimit(editor.draft.limitText) : null;
  const changed = editor ? quotaDraftChanged(editor.item, editor.draft) : false;
  const modelOrder: readonly ModelId[] = globalSettings?.modelOrder ?? PLATFORM_AI_MODELS;

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) quota.closeEditor();
      }}
    >
      <DialogContent size="lg" scene="crisp" className="psa-dialog">
        {editor ? (
          <>
            <DialogHeader>
              <DialogTitle>编辑团队 AI 配额</DialogTitle>
              <DialogDescription>
                {editor.item.teamName || '（未命名团队）'} · 配额版本
                {' '}
                {editor.item.hasCustomQuota ? `v${editor.item.version}` : '默认（尚未自定义）'}
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="psa-editor">
                <div className="psa-editor__meta">
                  <IdChip id={editor.item.teamId} />
                  <span className="psa-meta-chip">
                    <Users size={12} aria-hidden="true" />
                    <span className="ui-num">{formatCount(editor.item.memberCount)}</span> 成员
                  </span>
                  <span className="psa-meta-chip">
                    <CalendarDays size={12} aria-hidden="true" />
                    <span className="ui-num">{formatCount(editor.item.eventCount)}</span> 活动
                  </span>
                </div>

                {editorConflict ? (
                  <Banner
                    tone="danger"
                    icon={<ShieldAlert size={15} />}
                    live="assertive"
                    title="保存被拒绝：该团队配额已被其他超管更新"
                    actions={(
                      <Button
                        type="button"
                        variant={BTN_PRIMARY}
                        size={BTN_SM}
                        onClick={() => void quota.refetchEditor()}
                        disabled={locked}
                      >
                        <RefreshCw size={13} className={cx(editorRefetching && 'psa-spin')} aria-hidden="true" />
                        重新拉取最新配额
                      </Button>
                    )}
                  >
                    当前编辑基于{editor.item.hasCustomQuota ? ` v${editor.item.version}` : '默认配额'}，为避免覆盖他人改动，本次未写入。
                    重新拉取会以最新版本替换下方字段。
                  </Banner>
                ) : null}

                {quota.editorError ? (
                  <Banner tone="danger" icon={<ShieldAlert size={15} />} live="assertive">
                    {quota.editorError}
                  </Banner>
                ) : null}

                {quota.editorNotice ? (
                  <Banner tone="info" icon={<Info size={15} />}>{quota.editorNotice}</Banner>
                ) : null}

                <div className="psa-editor__group">
                  <div className="psa-editor__row">
                    <div className="psa-editor__row-text">
                      <strong>AI 填单总开关</strong>
                      <small>停用后该团队所有 AI 填单请求都会被拒绝，其余配置保留。</small>
                    </div>
                    <Switch
                      checked={editor.draft.aiEnabled}
                      label="AI 填单总开关"
                      disabled={locked}
                      onChange={next => quota.updateDraft({ aiEnabled: next })}
                    />
                  </div>
                  <div className="psa-editor__row">
                    <div className="psa-editor__row-text">
                      <strong>允许图片视觉解析</strong>
                      <small>关闭后该团队只能提交文本，不能上传图片交给模型识别。</small>
                    </div>
                    <Switch
                      checked={editor.draft.allowVision}
                      label="允许图片视觉解析"
                      disabled={locked}
                      onChange={next => quota.updateDraft({ allowVision: next })}
                    />
                  </div>
                </div>

                <div className="psa-editor__section">
                  <label className="psa-field" htmlFor={`${uid}-limit`}>
                    <span className="psa-field__label">月度调用上限</span>
                    <span className="psa-limit">
                      <input
                        id={`${uid}-limit`}
                        className="psa-input ui-num psa-limit__input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        value={editor.draft.limitText}
                        disabled={locked}
                        aria-invalid={limitValue === null ? true : undefined}
                        onChange={event => quota.updateDraft({
                          limitText: event.target.value.replace(/[^\d]/g, '').slice(0, 9),
                        })}
                      />
                      <span className="psa-limit__unit">次 / 月</span>
                    </span>
                  </label>
                  <div className="psa-quick" role="group" aria-label="常用上限">
                    {QUOTA_LIMIT_PRESETS.map(value => (
                      <button
                        key={value}
                        type="button"
                        className="psa-quick__item ui-num"
                        data-active={limitValue === value ? 'true' : 'false'}
                        disabled={locked}
                        onClick={() => quota.updateDraft({ limitText: String(value) })}
                      >
                        {formatCount(value)}
                      </button>
                    ))}
                  </div>
                  {limitValue === null ? (
                    <span className="psa-field__error" role="alert">请输入不小于 0 的整数。</span>
                  ) : limitValue === 0 ? (
                    <span className="psa-field__hint psa-field__hint--warn">上限为 0 时本月不再允许任何 AI 调用。</span>
                  ) : limitValue < editor.item.usedCalls ? (
                    <span className="psa-field__hint psa-field__hint--warn">
                      新上限低于本月已用的 <span className="ui-num">{formatCount(editor.item.usedCalls)}</span> 次，本月剩余将为 0。
                    </span>
                  ) : (
                    <span className="psa-field__hint">
                      保存后本月剩余约 <span className="ui-num">{formatCount(limitValue - editor.item.usedCalls)}</span> 次。
                    </span>
                  )}
                </div>

                <fieldset className="psa-editor__section psa-fieldset" disabled={locked}>
                  <legend className="psa-field__label">允许使用的模型</legend>
                  <div className="psa-check-grid">
                    {modelOrder.map(id => {
                      const meta = PLATFORM_AI_MODEL_META[id];
                      const checked = editor.draft.allowedModels.includes(id);
                      const globallyOff = globalSettings !== null && !globalSettings.enabledModels.includes(id);
                      return (
                        <label key={id} className="psa-check" data-checked={checked ? 'true' : 'false'}>
                          <input
                            type="checkbox"
                            className="psa-check__input"
                            checked={checked}
                            onChange={() => quota.toggleAllowedModel(id)}
                          />
                          <span className="psa-check__box" aria-hidden="true">
                            {checked ? <Check size={12} /> : null}
                          </span>
                          <span className="psa-check__text">
                            <strong>{meta.label}</strong>
                            <small>
                              {globallyOff
                                ? '全局已停用：勾选后在全局重新启用前也不会被调用'
                                : globalSettings ? '全局已启用' : meta.providerHint}
                            </small>
                          </span>
                          {globallyOff ? <Badge tone="warn">全局停用</Badge> : null}
                        </label>
                      );
                    })}
                  </div>
                  {editor.draft.allowedModels.length === 0 ? (
                    <span className="psa-field__hint psa-field__hint--warn">未允许任何模型，等同于该团队无法使用 AI 填单。</span>
                  ) : null}
                </fieldset>

                <div className="psa-editor__usage">
                  <Gauge size={16} aria-hidden="true" />
                  <div>
                    <strong>
                      {formatYm(editor.item.usageYm)}已用
                      {' '}
                      <span className="ui-num">{formatCount(editor.item.usedCalls)}</span>
                      {' '}
                      次
                    </strong>
                    <small>
                      保存配置不会清空当月已用次数；团队正常的 AI 调用只累计用量，不会改变配额版本号。
                    </small>
                  </div>
                </div>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant={BTN_SECONDARY}
                size={BTN_SM}
                onClick={quota.closeEditor}
                disabled={editorSaving}
              >
                取消
              </Button>
              <Button
                type="button"
                variant={BTN_PRIMARY}
                size={BTN_SM}
                onClick={() => void quota.saveEditor()}
                disabled={locked || editorConflict || !changed || limitValue === null}
              >
                {editorSaving
                  ? <RefreshCw size={14} className="psa-spin" aria-hidden="true" />
                  : <Save size={14} aria-hidden="true" />}
                {editorSaving ? '保存中…' : '保存配额'}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
