import { Users, CalendarDays, Power, Eye, EyeOff, Pencil, Search, X, RefreshCw, Check, ShieldAlert, ChevronLeft, ChevronRight } from 'lucide-react';
import { PLATFORM_AI_MODEL_META, type PlatformTeamAiQuotaItem, type PlatformAiSettings } from '../../lib/platform-super-admin.ts';
import { Button } from '../../ui/index.ts';
import { type ModelId, formatCount, formatDateTime, TEAM_PAGE_LIMIT, formatYm } from './model.ts';
import { IdChip, Badge, UsageMeter, BTN_SECONDARY, BTN_SM, BTN_GHOST, cx, Banner } from './primitives.tsx';
import type { QuotaWorkbenchModel } from './use-quota-workbench.ts';

/* ==========================================================================
   Quota workbench
   ========================================================================== */

export function AllowedModelTags({
  models,
  globalEnabled,
}: {
  models: readonly ModelId[];
  globalEnabled: readonly ModelId[] | null;
}) {
  if (models.length === 0) return <span className="psa-muted">未允许任何模型</span>;
  return (
    <ul className="psa-tags">
      {models.map(id => {
        const globallyOff = globalEnabled !== null && !globalEnabled.includes(id);
        return (
          <li
            key={id}
            className="psa-tag"
            data-off={globallyOff ? 'true' : 'false'}
            title={globallyOff ? '该模型已在全局停用，不会被调用' : PLATFORM_AI_MODEL_META[id].providerHint}
          >
            {PLATFORM_AI_MODEL_META[id].label}
          </li>
        );
      })}
    </ul>
  );
}

export function QuotaRow({
  item,
  globalEnabled,
  onEdit,
}: {
  item: PlatformTeamAiQuotaItem;
  globalEnabled: readonly ModelId[] | null;
  onEdit: (item: PlatformTeamAiQuotaItem) => void;
}) {
  return (
    <tr className="psa-row" data-ai={item.aiEnabled ? 'on' : 'off'}>
      <td className="psa-cell psa-cell--team" data-label="团队">
        <div className="psa-team">
          <strong className="psa-team__name" title={item.teamName}>{item.teamName || '（未命名团队）'}</strong>
          <IdChip id={item.teamId} />
        </div>
      </td>
      <td className="psa-cell" data-label="规模">
        <div className="psa-scale">
          <span title="成员数">
            <Users size={13} aria-hidden="true" />
            <span className="ui-num">{formatCount(item.memberCount)}</span> 成员
          </span>
          <span title="活动数">
            <CalendarDays size={13} aria-hidden="true" />
            <span className="ui-num">{formatCount(item.eventCount)}</span> 活动
          </span>
        </div>
      </td>
      <td className="psa-cell" data-label="配额">
        {item.hasCustomQuota
          ? <Badge tone="accent" title={`最近更新：${formatDateTime(item.updatedAt)}`}><span className="ui-num">v{item.version}</span></Badge>
          : <Badge tone="neutral" title="尚未自定义，使用平台默认配额">默认</Badge>}
      </td>
      <td className="psa-cell" data-label="开关">
        <div className="psa-flags">
          <Badge tone={item.aiEnabled ? 'ok' : 'danger'} icon={<Power size={11} aria-hidden="true" />}>
            {item.aiEnabled ? 'AI 启用' : 'AI 已停用'}
          </Badge>
          <Badge
            tone={item.allowVision ? 'info' : 'neutral'}
            icon={item.allowVision ? <Eye size={11} aria-hidden="true" /> : <EyeOff size={11} aria-hidden="true" />}
          >
            读图视觉 {item.allowVision ? '开' : '关'}
          </Badge>
        </div>
      </td>
      <td className="psa-cell" data-label="允许模型">
        <AllowedModelTags models={item.allowedModels} globalEnabled={globalEnabled} />
      </td>
      <td className="psa-cell psa-cell--usage" data-label="当月用量">
        <UsageMeter item={item} />
      </td>
      <td className="psa-cell psa-cell--action" data-label="操作">
        <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={() => onEdit(item)}>
          <Pencil size={13} aria-hidden="true" />
          编辑配额
        </Button>
      </td>
    </tr>
  );
}

export function QuotaWorkbench({
  quota,
  globalSettings,
}: {
  quota: QuotaWorkbenchModel;
  globalSettings: PlatformAiSettings | null;
}) {
  const { page, loadState, loadError } = quota;
  const loading = loadState === 'loading' || loadState === 'refreshing' || loadState === 'idle';
  const limit = page?.limit ?? TEAM_PAGE_LIMIT;
  const offset = page?.offset ?? quota.query.offset;
  const total = page?.total ?? 0;
  const pageIndex = Math.floor(offset / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));
  const globalEnabled = globalSettings ? globalSettings.enabledModels : null;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = page ? offset + page.items.length : 0;

  return (
    <div className="psa-workbench">
      <div className="psa-toolbar">
        <form
          className="psa-search"
          role="search"
          onSubmit={event => {
            event.preventDefault();
            quota.submitSearch();
          }}
        >
          <div className="psa-search__field">
            <Search size={15} className="psa-search__icon" aria-hidden="true" />
            <input
              type="text"
              className="psa-input psa-search__input"
              value={quota.searchInput}
              placeholder="按团队名称或团队 UUID 检索"
              aria-label="按团队名称或团队 UUID 检索"
              enterKeyHint="search"
              spellCheck={false}
              autoComplete="off"
              onChange={event => quota.setSearchInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && quota.searchInput) {
                  event.preventDefault();
                  quota.clearSearch();
                }
              }}
            />
            {quota.searchInput ? (
              <button type="button" className="psa-search__clear" aria-label="清除检索" onClick={quota.clearSearch}>
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <Button type="submit" variant={BTN_SECONDARY} size={BTN_SM}>检索</Button>
        </form>
        <div className="psa-toolbar__meta">
          <span className="psa-meta-chip">
            计费月份
            <strong className="ui-num">{page ? formatYm(page.usageYm) : '—'}</strong>
          </span>
          <span className="psa-meta-chip">
            团队总数
            <strong className="ui-num">{page ? formatCount(total) : '—'}</strong>
          </span>
          <Button
            type="button"
            variant={BTN_GHOST}
            size={BTN_SM}
            onClick={quota.reload}
            disabled={loadState === 'loading' || loadState === 'refreshing'}
          >
            <RefreshCw
              size={13}
              className={cx((loadState === 'loading' || loadState === 'refreshing') && 'psa-spin')}
              aria-hidden="true"
            />
            刷新
          </Button>
        </div>
      </div>

      {quota.query.search ? (
        <p className="psa-filter-note">
          当前检索：<span className="psa-filter-note__term">{quota.query.search}</span>
          <button type="button" className="psa-linkbtn" onClick={quota.clearSearch}>清除检索</button>
        </p>
      ) : null}

      {quota.notice ? (
        <Banner
          tone="ok"
          icon={<Check size={15} />}
          actions={(
            <button type="button" className="psa-iconbtn" aria-label="关闭提示" onClick={quota.dismissNotice}>
              <X size={14} aria-hidden="true" />
            </button>
          )}
        >
          {quota.notice}
        </Banner>
      ) : null}

      {loadError ? (
        <Banner
          tone={page ? 'warn' : 'danger'}
          icon={<ShieldAlert size={15} />}
          live="assertive"
          title={page ? '刷新失败，显示的是上次载入的数据' : '无法载入团队配额列表'}
          actions={(
            <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={quota.reload}>
              重试
            </Button>
          )}
        >
          {loadError}
        </Banner>
      ) : null}

      {!page && loading ? (
        <div className="psa-table-wrap" aria-busy="true">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="psa-skeleton psa-skeleton--row" />
          ))}
        </div>
      ) : null}

      {page && page.items.length === 0 ? (
        <div className="psa-empty">
          <Users size={20} aria-hidden="true" />
          <strong>{quota.query.search ? '没有匹配的团队' : '暂无团队'}</strong>
          <span>{quota.query.search ? '请尝试其他名称或完整的团队 UUID。' : '平台上尚未创建任何团队。'}</span>
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <div className="psa-table-wrap" data-refreshing={loadState === 'refreshing' ? 'true' : 'false'} aria-busy={loadState === 'refreshing'}>
          <table className="psa-table">
            <caption className="psa-sr-only">团队 AI 配额列表</caption>
            <thead>
              <tr>
                <th scope="col">团队</th>
                <th scope="col">规模</th>
                <th scope="col">配额</th>
                <th scope="col">开关</th>
                <th scope="col">允许模型</th>
                <th scope="col">当月用量</th>
                <th scope="col"><span className="psa-sr-only">操作</span></th>
              </tr>
            </thead>
            <tbody>
              {page.items.map(item => (
                <QuotaRow key={item.teamId} item={item} globalEnabled={globalEnabled} onEdit={quota.openEditor} />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {page && total > 0 ? (
        <nav className="psa-pager" aria-label="团队列表翻页">
          <span className="psa-pager__info">
            第 <span className="ui-num">{rangeStart}–{rangeEnd}</span> 条，共 <span className="ui-num">{formatCount(total)}</span> 个团队
          </span>
          <div className="psa-pager__buttons">
            <Button
              type="button"
              variant={BTN_SECONDARY}
              size={BTN_SM}
              onClick={() => quota.goPage(-1)}
              disabled={loading || offset === 0}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              上一页
            </Button>
            <span className="psa-pager__page ui-num">{pageIndex} / {pageCount}</span>
            <Button
              type="button"
              variant={BTN_SECONDARY}
              size={BTN_SM}
              onClick={() => quota.goPage(1)}
              disabled={loading || offset + limit >= total}
            >
              下一页
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </nav>
      ) : null}
    </div>
  );
}
