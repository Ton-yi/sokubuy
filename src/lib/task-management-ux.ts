/**
 * Stage 8K 任务管理页交互辅助（纯函数，不依赖 React／DOM 全局对象，可在 Node 单元测试中直接执行）。
 */

export type TaskManagementEditorMode = 'task' | 'batch' | 'add' | 'booth' | 'ai';

const interactiveRowSelector = 'button, a, input, select, textarea, label, [data-stop-row]';

type ClosestCapable = { closest: (selector: string) => unknown };

function hasClosest(value: unknown): value is ClosestCapable {
  return typeof value === 'object' && value !== null && typeof (value as { closest?: unknown }).closest === 'function';
}

/**
 * 判断行级点击是否来自行内的独立交互元件（勾选框、核对标签、按钮、链接或显式标记 `data-stop-row` 的单元格）。
 * 以鸭子类型检查 `closest`，在无全局 `Element` 的环境中同样可用；文字节点会回退到其父元素。
 */
export function isInteractiveRowTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  const element = hasClosest(target) ? target : (target as { parentElement?: unknown }).parentElement;
  if (!hasClosest(element)) return false;
  const match = element.closest(interactiveRowSelector);
  return match !== null && match !== undefined;
}

/** 左侧列表严格单一焦点：检视商品时只亮商品行，检视摊位时只亮摊位行，新增／批量改日不残留亮条。 */
export function resolveListFocus(
  editor: TaskManagementEditorMode,
  currentTaskId?: string,
  editingBoothId?: string,
): { activeTaskId?: string; activeBoothId?: string } {
  if (editor === 'task') return { activeTaskId: currentTaskId, activeBoothId: undefined };
  if (editor === 'booth') return { activeTaskId: undefined, activeBoothId: editingBoothId };
  return { activeTaskId: undefined, activeBoothId: undefined };
}

/** 任务表格总栏数：勾选、商品、状态、指派、（核对）、操作。 */
export function taskTableColSpan(reviewActive: boolean): 5 | 6 {
  return reviewActive ? 6 : 5;
}

/** 同一目标直接放行；切换到不同目标时，仅在当前编辑存在未保存修改时拦截。 */
export function shouldGuardEditorSwitch(dirty: boolean, isSameTarget: boolean): boolean {
  if (isSameTarget) return false;
  return dirty;
}

export type TaskEntryDirtyProduct = {
  name: string;
  price: string;
  quantity: string;
  cap: string;
  productImages?: readonly unknown[];
};

export type TaskEntryDirtyBoothDraft = {
  text: string;
  original: string;
  catalogImages?: readonly unknown[];
};

export type TaskEntryDirtyBoothUrlDraft = {
  value: string | null;
  original: string | null;
};

export type TaskEntryDirtyInput = {
  customer: string;
  /** 「添加并继续」后沿用的客户名；当前客户名与其一致时不视为修改（默认空字符串）。 */
  baselineCustomer?: string;
  products: readonly TaskEntryDirtyProduct[];
  priority: string;
  orderNote: string;
  orderPictures: readonly unknown[] | number;
  /** 当前输入的社团名；与 `existingBoothName` 不同时视为修改。 */
  boothName?: string | null;
  existingBoothName?: string | null;
  boothDrafts?: Readonly<Record<string, TaskEntryDirtyBoothDraft>>;
  boothUrlDrafts?: Readonly<Record<string, TaskEntryDirtyBoothUrlDraft>>;
};

/** 自由文字：只去除首尾空白，保留全半形差异，与新增任务保存时的取值一致。 */
function trimmed(value: string | null | undefined): string {
  return (value ?? '').trim();
}

/** 数字栏（参考价、上限、数量）：保存时会先做 NFKC 正规化，全角数字与半角数字视为相同。 */
function normalizedNumber(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKC').trim();
}

function count(value: readonly unknown[] | number | undefined): number {
  if (typeof value === 'number') return value;
  return value?.length ?? 0;
}

/**
 * 新增任务表单是否已有需要保护的草稿。
 * 预填的活动日、展厅与摊位不算草稿；客户名、商品名、参考价、上限、非 1 数量、多项商品、非普通优先级、
 * 订单备注／附图，以及摊位社团名、资讯链接、摊位备注或品书图的修改均视为未保存内容。
 */
export function isTaskEntryDraftDirty(input: TaskEntryDirtyInput): boolean {
  if (trimmed(input.customer) !== trimmed(input.baselineCustomer)) return true;
  if (input.products.length > 1) return true;
  for (const product of input.products) {
    if (trimmed(product.name) || normalizedNumber(product.price) || normalizedNumber(product.cap)) return true;
    const quantity = normalizedNumber(product.quantity);
    if (quantity !== '1') return true;
    if (count(product.productImages) > 0) return true;
  }
  if (input.priority !== 'normal') return true;
  if (trimmed(input.orderNote)) return true;
  if (count(input.orderPictures) > 0) return true;
  const boothName = trimmed(input.boothName);
  if (boothName && boothName !== trimmed(input.existingBoothName)) return true;
  for (const draft of Object.values(input.boothDrafts ?? {})) {
    if (trimmed(draft.text) !== trimmed(draft.original)) return true;
    if (count(draft.catalogImages) > 0) return true;
  }
  for (const draft of Object.values(input.boothUrlDrafts ?? {})) {
    if (trimmed(draft.value) !== trimmed(draft.original)) return true;
  }
  return false;
}
