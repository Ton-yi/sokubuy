import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { ArrowRight, Lock, RotateCcw, Search, ShieldCheck, TriangleAlert } from 'lucide-react';
import type {
  ExcelDeleteCandidate,
  ExcelImportItemStatus,
  ExcelImportPlan,
  ExcelImportPlanItem,
  ExcelManualBoothOverride,
  ExcelMatchedBooth,
  ExcelRowResolution,
} from '../../lib/excel/types.ts';
import type { ExcelAvailableBoothOption } from './ExcelImportDialog.tsx';

export type ExcelImportConflictListProps = {
  plan: ExcelImportPlan;
  availableBooths: readonly ExcelAvailableBoothOption[];
  disabled: boolean;
  fullSyncConfirmed: boolean;
  manualOverrideKeys?: ReadonlySet<string>;
  onFullSyncConfirmedChange: (value: boolean) => void;
  onToggleItemResolution: (rowKey: string, resolution: ExcelRowResolution) => void;
  onSelectBoothOverride: (rowKey: string, override: ExcelManualBoothOverride | null) => void;
  onToggleDeleteCandidate: (taskId: string, selected: boolean) => void;
};

type ListTab = 'conflict' | 'update' | 'new' | 'sync';
type Task = ExcelDeleteCandidate['existingTask'];

const PAGE = 60;
const PICKER_MAX_RESULTS = 40;

const DEFAULT_REASON: Partial<Record<ExcelImportItemStatus, string>> = {
  conflict_unmatched_booth: '未在当前活动地图中找到该摊位',
  conflict_ambiguous_booth: '该摊位编号对应多个位置，需手动指定',
  conflict_locked_task: '已有现场购买记录或已结算冻结，不可覆盖',
  conflict_invalid_row: '该行内容不完整或格式无效',
};

function boothValue(booth: { boothId: string; joinedBoothId?: string | undefined }): string {
  return `${booth.boothId}|${booth.joinedBoothId ?? ''}`;
}

function candidateLabel(booth: ExcelMatchedBooth): string {
  const base = [booth.hallName, booth.boothCode].filter(Boolean).join(' ');
  return booth.currentBoothName ? `${base} · ${booth.currentBoothName}` : base;
}

function taskLabel(task: Task): string {
  const { row } = task;
  return [[row.hallName, row.boothCode].filter(Boolean).join(' '), row.customerName, row.itemName].filter(Boolean).join(' · ');
}

function ItemHead({ item, overridden }: { item: ExcelImportPlanItem; overridden: boolean }) {
  const { row, matchedBooth } = item;
  const booth = matchedBooth
    ? [matchedBooth.hallName, matchedBooth.boothCode].filter(Boolean).join(' ')
    : [row.rawDay, row.hallName, row.boothCode].filter(Boolean).join(' ');
  return (
    <div className="excel-io-item-head">
      <span className="excel-io-code">{booth || '（未填摊位）'}</span>
      {overridden && <span className="excel-io-pill" data-tone="accent">已手动指定</span>}
      <span className="excel-io-item-title">{[row.customerName, row.itemName].filter(Boolean).join(' · ') || '（未填商品）'}</span>
      <span className="excel-io-muted">
        {row.sheetName} · 第 <span className="ui-num">{row.rowNumber}</span> 行
      </span>
    </div>
  );
}

function ResolutionToggle({
  item,
  applyLabel,
  disabled,
  overridden,
  onChange,
  onClearOverride,
}: {
  item: ExcelImportPlanItem;
  applyLabel: string;
  disabled: boolean;
  overridden: boolean;
  onChange: (rowKey: string, resolution: ExcelRowResolution) => void;
  onClearOverride: (rowKey: string) => void;
}) {
  return (
    <div className="excel-io-override-bar">
      <div className="excel-io-resolve" role="group" aria-label="处理方式">
        {(['apply', 'skip'] as const).map(value => (
          <button
            key={value}
            type="button"
            className="excel-io-resolve-btn"
            aria-pressed={item.resolution === value}
            disabled={disabled}
            onClick={() => onChange(item.key, value)}
          >
            {value === 'apply' ? applyLabel : '跳过'}
          </button>
        ))}
      </div>
      {overridden && (
        <button
          type="button"
          className="excel-io-undo-btn"
          disabled={disabled}
          onClick={() => onClearOverride(item.key)}
        >
          <RotateCcw size={12} aria-hidden="true" />撤销指定
        </button>
      )}
    </div>
  );
}

function InlineBoothPicker({
  availableBooths,
  disabled,
  onPick,
  onClose,
}: {
  availableBooths: readonly ExcelAvailableBoothOption[];
  disabled: boolean;
  onPick: (override: ExcelManualBoothOverride) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.normalize('NFKC').trim().toLowerCase();
    if (!q) return availableBooths.slice(0, PICKER_MAX_RESULTS);
    const hits: ExcelAvailableBoothOption[] = [];
    for (const opt of availableBooths) {
      if (opt.label.normalize('NFKC').toLowerCase().includes(q) || opt.code.normalize('NFKC').toLowerCase().includes(q)) {
        hits.push(opt);
        if (hits.length >= PICKER_MAX_RESULTS) break;
      }
    }
    return hits;
  }, [availableBooths, query]);

  return (
    <div className="excel-io-picker">
      <div className="excel-io-picker-search">
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          value={query}
          disabled={disabled}
          autoFocus
          placeholder="搜索摊位编号、展厅或社团名…"
          aria-label="搜索目标摊位"
          onChange={event => setQuery(event.currentTarget.value)}
        />
        <button type="button" className="excel-io-undo-btn" onClick={onClose}>收起</button>
      </div>
      {filtered.length === 0 ? (
        <p className="excel-io-muted">没有匹配的可用摊位。</p>
      ) : (
        <ul className="excel-io-picker-list" role="listbox" aria-label="可选摊位">
          {filtered.map(option => (
            <li key={boothValue(option)}>
              <button
                type="button"
                className="excel-io-picker-opt"
                disabled={disabled}
                onClick={() => {
                  onPick(option.joinedBoothId ? { boothId: option.boothId, joinedBoothId: option.joinedBoothId } : { boothId: option.boothId });
                  onClose();
                }}
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ConflictBody({
  item,
  availableBooths,
  disabled,
  overridden,
  pickerOpen,
  onTogglePicker,
  onSelect,
}: {
  item: ExcelImportPlanItem;
  availableBooths: readonly ExcelAvailableBoothOption[];
  disabled: boolean;
  overridden: boolean;
  pickerOpen: boolean;
  onTogglePicker: () => void;
  onSelect: (rowKey: string, override: ExcelManualBoothOverride | null) => void;
}) {
  const reason = item.reason ?? DEFAULT_REASON[item.status] ?? '';
  const boothIssue = item.status === 'conflict_unmatched_booth' || item.status === 'conflict_ambiguous_booth';
  if (!boothIssue) {
    const locked = item.status === 'conflict_locked_task';
    return (
      <>
        <p className="excel-io-reason" data-tone={locked ? 'warn' : 'danger'}>
          {locked ? <Lock size={13} aria-hidden="true" /> : <TriangleAlert size={13} aria-hidden="true" />}
          <span>{locked ? '受保护' : '无效行'} · {reason}</span>
        </p>
        {overridden && (
          <div className="excel-io-override-bar">
            <button type="button" className="excel-io-undo-btn" disabled={disabled} onClick={() => onSelect(item.key, null)}>
              <RotateCcw size={12} aria-hidden="true" />撤销手动指定摊位
            </button>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <p className="excel-io-reason" data-tone="warn">
        <TriangleAlert size={13} aria-hidden="true" />
        <span>{reason}</span>
      </p>
      {item.boothCandidates.length > 0 && (
        <div className="excel-io-candidates" role="group" aria-label="候选摊位">
          {item.boothCandidates.map(candidate => (
            <button
              key={boothValue(candidate)}
              type="button"
              className="excel-io-candidate"
              disabled={disabled}
              onClick={() => onSelect(item.key, candidate.joinedBoothId
                ? { boothId: candidate.boothId, joinedBoothId: candidate.joinedBoothId }
                : { boothId: candidate.boothId })}
            >
              {candidateLabel(candidate)}
            </button>
          ))}
        </div>
      )}
      <div className="excel-io-override-bar">
        <button
          type="button"
          className="excel-io-candidate"
          aria-expanded={pickerOpen}
          disabled={disabled || availableBooths.length === 0}
          onClick={onTogglePicker}
        >
          {pickerOpen ? '收起摊位搜索' : '手动指定摊位…'}
        </button>
      </div>
      {pickerOpen && (
        <InlineBoothPicker
          availableBooths={availableBooths}
          disabled={disabled}
          onPick={override => onSelect(item.key, override)}
          onClose={onTogglePicker}
        />
      )}
    </>
  );
}

export default function ExcelImportConflictList(props: ExcelImportConflictListProps) {
  const {
    plan, availableBooths, disabled, fullSyncConfirmed, manualOverrideKeys,
    onFullSyncConfirmedChange, onToggleItemResolution, onSelectBoothOverride, onToggleDeleteCandidate,
  } = props;
  const tabIdBase = useId();
  const [chosen, setChosen] = useState<ListTab | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);

  const buckets = useMemo(() => ({
    conflict: plan.items.filter(item => item.status.startsWith('conflict_')),
    update: plan.items.filter(item => item.status === 'update'),
    new: plan.items.filter(item => item.status === 'new'),
  }), [plan.items]);

  const showSync = plan.mode === 'full_sync' || plan.protectedKeep.length > 0;
  const tabs: { id: ListTab; label: string; count: number }[] = [
    { id: 'conflict', label: '需处理 / 冲突', count: buckets.conflict.length },
    { id: 'update', label: '更新明细', count: buckets.update.length },
    { id: 'new', label: '新增预览', count: buckets.new.length },
  ];
  if (showSync) tabs.push({ id: 'sync', label: '全量移除与保护', count: plan.deleteCandidates.length + plan.protectedKeep.length });

  const selectedDeleteCount = plan.deleteCandidates.filter(candidate => candidate.selected).length;
  const fallback: ListTab = plan.mode === 'full_sync' && selectedDeleteCount > 0 && !fullSyncConfirmed
    ? 'sync'
    : (tabs.find(tab => tab.count > 0)?.id ?? 'new');
  const active: ListTab = chosen && tabs.some(tab => tab.id === chosen) ? chosen : fallback;
  const items: readonly ExcelImportPlanItem[] = active === 'sync' ? [] : buckets[active];

  function selectTab(next: ListTab) {
    setChosen(next);
    setLimit(PAGE);
    setEditingRowKey(null);
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    const target = tabs[nextIndex];
    selectTab(target.id);
    document.getElementById(`${tabIdBase}-tab-${target.id}`)?.focus();
  }

  return (
    <section className="excel-io-review" aria-label="导入明细">
      <div className="excel-io-filters" role="tablist" aria-label="明细分类">
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            id={`${tabIdBase}-tab-${tab.id}`}
            type="button"
            role="tab"
            className="excel-io-filter"
            aria-selected={active === tab.id}
            aria-controls={`${tabIdBase}-panel`}
            tabIndex={active === tab.id ? 0 : -1}
            data-tone={tab.id === 'conflict' && tab.count > 0 ? 'warn' : undefined}
            onKeyDown={event => handleTabKeyDown(event, index)}
            onClick={() => selectTab(tab.id)}
          >
            {tab.label}
            <span className="ui-num">{tab.count}</span>
          </button>
        ))}
      </div>
      <div id={`${tabIdBase}-panel`} role="tabpanel" aria-labelledby={`${tabIdBase}-tab-${active}`} className="excel-io-panel">
        {active !== 'sync' && items.length === 0 && <p className="excel-io-empty">此分类暂无内容。</p>}
        {items.length > 0 && (
          <ul className="excel-io-items">
            {items.slice(0, limit).map(item => {
              const overridden = Boolean(manualOverrideKeys?.has(item.key));
              return (
                <li key={item.key} className="excel-io-item" data-status={item.status} data-skipped={item.resolution === 'skip' || undefined}>
                  <ItemHead item={item} overridden={overridden} />
                  {item.status === 'update' && (
                    <ul className="excel-io-diffs">
                      {item.diffs.map(diff => (
                        <li key={diff.field} className="excel-io-diff">
                          <span className="excel-io-diff-label">{diff.label}</span>
                          <s>{diff.before || '（空）'}</s>
                          <ArrowRight size={12} aria-label="改为" />
                          <strong>{diff.after || '（空）'}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                  {active === 'conflict' && (
                    <ConflictBody
                      item={item}
                      availableBooths={availableBooths}
                      disabled={disabled}
                      overridden={overridden}
                      pickerOpen={editingRowKey === item.key}
                      onTogglePicker={() => setEditingRowKey(current => (current === item.key ? null : item.key))}
                      onSelect={onSelectBoothOverride}
                    />
                  )}
                  {item.status === 'update' && (
                    <ResolutionToggle item={item} applyLabel="应用更新" disabled={disabled} overridden={overridden}
                      onChange={onToggleItemResolution} onClearOverride={key => onSelectBoothOverride(key, null)} />
                  )}
                  {item.status === 'new' && (
                    <ResolutionToggle item={item} applyLabel="导入" disabled={disabled} overridden={overridden}
                      onChange={onToggleItemResolution} onClearOverride={key => onSelectBoothOverride(key, null)} />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {items.length > limit && (
          <button type="button" className="excel-io-more-btn" onClick={() => setLimit(value => value + PAGE)}>
            再显示 {Math.min(PAGE, items.length - limit)} 项（剩余 <span className="ui-num">{items.length - limit}</span> 项）
          </button>
        )}
        {active === 'sync' && plan.mode === 'full_sync' && (
          <section className="excel-io-delete" aria-label="待移除任务">
            <p className="excel-io-muted">
              同步范围：{plan.syncScopeDays.map(day => day ?? '未定日').join('、') || '无同步范围'} · {plan.syncScopeHalls.join('、') || '全部展厅'}
            </p>
            {plan.deleteCandidates.length === 0 && <p className="excel-io-empty">同步范围内没有需要移除的表外任务。</p>}
            {plan.deleteCandidates.length > 0 && (
              <ul className="excel-io-items">
                {plan.deleteCandidates.map(candidate => (
                  <li key={candidate.key} className="excel-io-item" data-status="delete" data-skipped={!candidate.selected || undefined}>
                    <label className="excel-io-check">
                      <input
                        type="checkbox"
                        checked={candidate.selected}
                        disabled={disabled}
                        onChange={event => {
                          onToggleDeleteCandidate(candidate.existingTask.row.taskId, event.currentTarget.checked);
                          if (fullSyncConfirmed) onFullSyncConfirmedChange(false);
                        }}
                      />
                      <span>{taskLabel(candidate.existingTask)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {selectedDeleteCount > 0 && (
              <label className="excel-io-check excel-io-confirm">
                <input type="checkbox" checked={fullSyncConfirmed} disabled={disabled} onChange={event => onFullSyncConfirmedChange(event.currentTarget.checked)} />
                <span>我已核对以上 {selectedDeleteCount} 项表外未执行任务，确认移除</span>
              </label>
            )}
          </section>
        )}
        {active === 'sync' && plan.protectedKeep.length > 0 && (
          <section className="excel-io-shield" aria-label="受保护保留">
            <h4><ShieldCheck size={15} aria-hidden="true" />已自动保护 <span className="ui-num">{plan.protectedKeep.length}</span> 项</h4>
            <p className="excel-io-muted">已有现场购买记录或已结算冻结，不会被移除。</p>
            <ul>
              {plan.protectedKeep.map(item => (
                <li key={item.key}>
                  <span>{taskLabel(item.existingTask)}</span>
                  {item.reason && <span className="excel-io-muted">{item.reason}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}
