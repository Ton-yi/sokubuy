// 任务管理「全部收起／全部展开」的纯函数：不依赖 React 或 DOM，供桌面分组表与手机列表共用。

export interface CollapsibleGroupEntry {
  id: string;
  customerIds?: readonly string[];
}

export type GlobalCollapseAction = 'collapse' | 'expand';

export interface GlobalCollapseState {
  total: number;
  collapsedCount: number;
  allCollapsed: boolean;
  nextAction: GlobalCollapseAction;
}

/** 按首次出现顺序收集可折叠分组（摊位及其客户）的非空唯一 ID。 */
export function collectCollapsibleGroupIds(groups: readonly CollapsibleGroupEntry[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  const push = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const group of groups) {
    push(group.id);
    for (const customerId of group.customerIds ?? []) push(customerId);
  }
  return ids;
}

/** 只统计当前可见分组；已不在清单中的旧 ID 不计入。 */
export function computeGlobalCollapseState(
  collapsibleIds: readonly string[],
  collapsed: ReadonlySet<string>,
): GlobalCollapseState {
  const uniqueIds = [...new Set(collapsibleIds.filter(Boolean))];
  const total = uniqueIds.length;
  const collapsedCount = uniqueIds.filter(id => collapsed.has(id)).length;
  const allCollapsed = total > 0 && collapsedCount === total;
  return { total, collapsedCount, allCollapsed, nextAction: allCollapsed ? 'expand' : 'collapse' };
}

/** 返回新的集合：全部已收起时展开当前分组，否则收起当前分组。不修改传入的集合。 */
export function applyGlobalCollapseToggle(
  collapsibleIds: readonly string[],
  collapsed: ReadonlySet<string>,
): Set<string> {
  const next = new Set(collapsed);
  const state = computeGlobalCollapseState(collapsibleIds, collapsed);
  if (state.nextAction === 'expand') {
    for (const id of collapsibleIds) next.delete(id);
  } else {
    for (const id of collapsibleIds) if (id) next.add(id);
  }
  return next;
}
