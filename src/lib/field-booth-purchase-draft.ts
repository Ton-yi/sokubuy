import Dexie, { type Table } from 'dexie';
import { fieldInteger } from './field-money.ts';
import { boothProductLabel, hasNamedBoothProducts, fieldBoothProductGroups, suggestedPurchasePrice, type FieldBoothProductGroup } from './field-booth-todos.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { FieldTaskState } from './field-operations.ts';
import { matchBoothReceiptProduct, matchBoothReceiptProducts, type BoothProductEdit, type BoothPurchaseDraft, type BoothPurchaseSummary } from './field-booth-purchase.ts';

export const MAX_FIELD_PRODUCT_QUANTITY = 1_000_000;

export type BoothPurchaseInput = {
  outcome: BoothPurchaseDraft['outcome'];
  pendingOutcome?: BoothPurchaseDraft['outcome'];
  restoredOperationId?: string;
  productEditRevisions?: BoothPurchaseDraft['productEditRevisions'];
  amount: string;
  amountSource?: 'manual' | 'products';
  unitPrices?: Record<string, string>;
  note: string;
  counts: Record<string, string>;
  hdImages?: boolean;
  images: BoothPurchaseDraft['images'];
  versions: Record<string, string>;
};

type DraftLine = BoothPurchaseDraft['products'][number];
type ProductMatch = { product: FieldBoothProductGroup; lines: readonly DraftLine[] };

function mergeSubmissionLines(draft: BoothPurchaseDraft, matches: ProductMatch[]): BoothPurchaseDraft {
  if (matches.length === draft.products.length && matches.every(({ product, lines }) => lines.length === 1 && lines[0].key === product.key)) return draft;
  let amountSource = draft.amountSource;
  const revisions: NonNullable<BoothPurchaseDraft['productEditRevisions']> = {};
  const products: DraftLine[] = [];
  for (const { product, lines } of matches) {
    if (!lines.length) continue;
    const prices = new Set(lines.map(line => line.actualUnitPriceMinor).filter(price => price !== undefined));
    const [price] = prices;
    if (prices.size > 1 && draft.amountMinor !== null) amountSource = 'manual';
    const quantity = lines.reduce((total, line) => total + line.quantity, 0);
    products.push({ key: product.key, quantity, ...(prices.size > 0 && { actualUnitPriceMinor: prices.size === 1 ? price : null }) });
    // A revision for one historical line cannot describe the entire merged quantity or price.
    const revision = draft.productEditRevisions?.[product.key];
    if (revision && lines.length === 1 && lines[0].key === product.key) revisions[product.key] = revision;
  }
  return { ...draft, products, amountSource, productEditRevisions: Object.keys(revisions).length ? revisions : undefined };
}

export function fromBoothSubmission(draft: BoothPurchaseDraft, versions: Record<string, string>, restoredOperationId?: string,
  products?: readonly FieldBoothProductGroup[]): BoothPurchaseInput {
  if (products) draft = mergeSubmissionLines(draft, products.map(product => ({ product, lines: matchBoothReceiptProducts(draft, product) })));
  const unitPrices = Object.fromEntries(draft.products.filter(product => product.actualUnitPriceMinor !== undefined)
    .map(product => [product.key, product.actualUnitPriceMinor == null ? '' : String(product.actualUnitPriceMinor)]));
  return { outcome: draft.outcome, amount: draft.amountMinor == null ? '' : String(draft.amountMinor), note: draft.note,
    productEditRevisions: draft.productEditRevisions, amountSource: draft.amountSource ?? (draft.amountMinor == null ? 'products' : 'manual'), unitPrices,
    counts: Object.fromEntries(draft.products.map(product => [product.key, String(product.quantity)])),
    ...(draft.hdImages && { hdImages: true }), images: draft.images, versions, restoredOperationId };
}

function legacyKeyReferencePrice(key: string): string | undefined {
  try {
    const tuple: unknown = JSON.parse(key);
    if (Array.isArray(tuple) && tuple.length >= 2) {
      if (typeof tuple[1] === 'number' && Number.isSafeInteger(tuple[1]) && tuple[1] >= 0) return String(tuple[1]);
      if (tuple[1] === null) return '';
    }
  } catch {
    // Ignore non-tuple keys.
  }
}

/** Migrate persisted pre-merge draft counts/prices onto the current merged product keys. */
export function migrateBoothPurchaseInput(input: BoothPurchaseInput, products: readonly FieldBoothProductGroup[]): BoothPurchaseInput {
  const unitPriceEntries = input.unitPrices ?? {};
  const revisionEntries = input.productEditRevisions ?? {};
  const allKeys = [...new Set([...Object.keys(input.counts), ...Object.keys(unitPriceEntries), ...Object.keys(revisionEntries)])];
  if (!allKeys.length) return input;
  const currentKeys = new Set(products.map(product => product.key));
  if (allKeys.every(key => currentKeys.has(key))) return input;

  const keyEntries = allKeys.map(key => ({ key }));
  const counts: Record<string, string> = {};
  const unitPrices: Record<string, string> = {};
  const revisions: NonNullable<BoothPurchaseInput['productEditRevisions']> = {};
  let priceConflicted = false;

  for (const product of products) {
    const matched = matchBoothReceiptProducts({ products: keyEntries }, product).map(entry => entry.key);
    if (!matched.length) continue;

    const legacyRequested = new Map<string, number>();
    for (const row of product.rows) {
      const legacyKey = JSON.stringify([row.itemName, suggestedPurchasePrice(row), row.unitLabel ?? '件']);
      legacyRequested.set(legacyKey, (legacyRequested.get(legacyKey) ?? 0) + row.quantityRequested);
    }

    if (matched.length === 1 && legacyRequested.size <= 1) {
      const [oldKey] = matched;
      if (oldKey in input.counts) counts[product.key] = input.counts[oldKey];
      if (oldKey in unitPriceEntries) unitPrices[product.key] = unitPriceEntries[oldKey];
      if (oldKey === product.key && revisionEntries[oldKey]) revisions[product.key] = revisionEntries[oldKey];
      continue;
    }

    const matchedCountKeys = matched.filter(key => key in input.counts);
    if (matchedCountKeys.length) {
      const nonBlank = matchedCountKeys.filter(key => input.counts[key].trim() !== '');
      if (!nonBlank.length) {
        counts[product.key] = '';
      } else {
        let total = 0;
        let valid = true;
        for (const key of nonBlank) {
          const parsed = fieldInteger(input.counts[key].trim(), MAX_FIELD_PRODUCT_QUANTITY);
          if (parsed === null) { valid = false; break; }
          total += parsed;
        }
        if (valid && input.outcome === 'purchased') {
          for (const [legacyKey, req] of legacyRequested) {
            if (!nonBlank.includes(legacyKey)) total += req;
          }
        }
        counts[product.key] = valid ? String(Math.min(total, MAX_FIELD_PRODUCT_QUANTITY)) : '';
      }
    }

    const matchedPriceKeys = matched.filter(key => key in unitPriceEntries);
    if (matchedPriceKeys.length) {
      const priceKeys = [...new Set([...matched, ...legacyRequested.keys()])];
      const effectivePrices = new Set<string>();
      for (const key of priceKeys) {
        if (key in unitPriceEntries) effectivePrices.add(unitPriceEntries[key].trim());
        else effectivePrices.add(legacyKeyReferencePrice(key) ?? '');
      }
      if (effectivePrices.size === 1) {
        const [only] = effectivePrices;
        unitPrices[product.key] = only;
      } else {
        unitPrices[product.key] = '';
        priceConflicted = true;
      }
    }
  }

  const amountSource = priceConflicted && input.amount.trim() ? 'manual' : input.amountSource;
  return {
    ...input,
    amountSource,
    counts,
    unitPrices,
    productEditRevisions: Object.keys(revisions).length ? revisions : undefined,
  };
}

function receiptMemberKeys(rows: readonly CloudDemandTask[], states: ReadonlyMap<string, FieldTaskState>) {
  const keys = new Set<string>();
  for (const row of rows) {
    const key = states.get(row.taskId)?.boothPurchase?.memberProductKey;
    if (key) keys.add(key);
  }
  return keys;
}

function requestedQuantityCovered(lines: BoothPurchaseSummary['products'], rows: readonly CloudDemandTask[]) {
  let requested = 0;
  for (const line of lines) {
    if (line.requestedQuantity === undefined) return false;
    requested += line.requestedQuantity;
  }
  return requested === rows.reduce((sum, row) => sum + row.quantityRequested, 0);
}

export function initialBoothPurchaseInput(rows: readonly CloudDemandTask[], products: readonly FieldBoothProductGroup[],
  states: ReadonlyMap<string, FieldTaskState>, versions: Record<string, string>): BoothPurchaseInput {
  const records = rows.map(row => states.get(row.taskId));
  const productless = !hasNamedBoothProducts(products);
  const hasPartial = records.some(state => state?.purchase?.resultStatus === 'partial' || state?.boothPurchase?.outcome === 'partial');
  const receipt = records[0]?.boothPurchase;
  if (receipt && records.every(state => state?.boothPurchase?.id === receipt.id)) {
    const matches = products.map(product => ({ product, lines: matchBoothReceiptProducts(receipt, product, receiptMemberKeys(product.rows, states)) }));
    const matched = matches.flatMap(match => match.lines);
    if (matched.length === receipt.products.length && new Set(matched).size === matched.length && matches.every(match => match.lines.length > 0)) {
      const draft: BoothPurchaseDraft = { ...receipt, outcome: hasPartial ? 'partial' : receipt.outcome,
        amountSource: productless ? 'manual' : receipt.amountSource ?? undefined, images: [] };
      return fromBoothSubmission(mergeSubmissionLines(draft, matches), versions);
    }
  }

  const counts: Record<string, string> = {};
  const unitPrices: Record<string, string> = {};
  let totalAmount: number | null = 0;
  for (const product of products) {
    const recordedPrices = new Set<number | null>();
    let productCount = 0;
    let recorded = false;
    function addLine(line: { quantity: number; amountMinor?: number | null }, price?: number | null) {
      if (price !== undefined) recordedPrices.add(price);
      productCount += line.quantity;
      totalAmount = totalAmount === null || line.amountMinor == null ? null : totalAmount + line.amountMinor;
      recorded = true;
    }
    const slices = new Map<string, { receipt: BoothPurchaseSummary; rows: CloudDemandTask[] }>();
    for (const row of product.rows) {
      const state = states.get(row.taskId);
      const receipt = state?.boothPurchase;
      if (receipt) {
        const slice = slices.get(receipt.id);
        if (slice) slice.rows.push(row);
        else slices.set(receipt.id, { receipt, rows: [row] });
      } else if (state?.purchase) addLine(state.purchase, state.purchase.unitPriceMinor);
    }
    for (const { receipt, rows } of slices.values()) {
      const lines = matchBoothReceiptProducts(receipt, product, receiptMemberKeys(rows, states));
      if (lines.length && requestedQuantityCovered(lines, rows)) {
        for (const line of lines) addLine(line, line.actualUnitPriceMinor);
        continue;
      }
      const pendingKeys = new Set<string>();
      for (const row of rows) {
        const state = states.get(row.taskId)!;
        const member = state.boothPurchase!;
        const line = matchBoothReceiptProduct(member, product);
        if (member.memberPendingAllocation ?? (member.pendingAllocation && !state.purchase)) {
          if (line && !pendingKeys.has(line.key)) {
            pendingKeys.add(line.key);
            addLine(line, line.actualUnitPriceMinor);
          }
        } else if (state.purchase) addLine(state.purchase, line?.actualUnitPriceMinor);
      }
    }
    if (recordedPrices.size) {
      const [price] = recordedPrices;
      unitPrices[product.key] = recordedPrices.size === 1 && price != null ? String(price) : '';
    }
    if (recorded) counts[product.key] = String(productCount);
  }
  const recorded = records.length > 0 && records.every(state => state?.boothPurchase || state?.purchase);
  let outcome: BoothPurchaseInput['outcome'] = 'purchased';
  if (recorded) outcome = hasPartial ? 'partial' : products.length ? quantityOutcome(products, counts) : 'purchased';
  else if (records.some(state => state?.provisional === 'partial')) outcome = 'partial';
  else if (records.length && records.every(state => state?.provisional === 'unavailable')) outcome = 'unavailable';
  const boothExpenses = new Map(records.flatMap(state => {
    const receipt = state?.boothPurchase;
    return receipt && receipt.boothExpenseMinor !== undefined ? [[receipt.id, receipt.boothExpenseMinor] as const] : [];
  }));
  for (const expense of boothExpenses.values()) {
    totalAmount = totalAmount === null || expense === null ? null : totalAmount + expense;
  }
  const amount = recorded && Number.isSafeInteger(totalAmount) ? String(totalAmount) : '';
  const notes = [...new Set(records.map(state => state?.boothPurchase?.note ?? state?.purchase?.note).filter(Boolean))];
  return { outcome, amount, amountSource: recorded || productless ? 'manual' : 'products', unitPrices, counts, note: notes.join('\n'), versions, images: [] };
}

export function productQuantityInput(input: BoothPurchaseInput, product: FieldBoothProductGroup) {
  if (input.outcome === 'unavailable') return '0';
  if (!product.name.trim() && !input.counts[product.key]?.trim()) return String(product.quantity);
  if (input.outcome === 'purchased') {
    const raw = input.counts[product.key]?.trim();
    const parsed = raw ? fieldInteger(raw, MAX_FIELD_PRODUCT_QUANTITY) : null;
    return String(parsed !== null && parsed >= product.quantity ? parsed : product.quantity);
  }
  if (!(product.key in input.counts)) return String(product.quantity);
  return input.counts[product.key] ?? '';
}

export function hasPositiveBoothProductCount(
  counts: Readonly<Record<string, string>>,
  products: readonly FieldBoothProductGroup[],
): boolean {
  return products.some(product => {
    const raw = counts[product.key]?.trim();
    const parsed = raw ? fieldInteger(raw, MAX_FIELD_PRODUCT_QUANTITY) : null;
    return parsed !== null && parsed > 0;
  });
}

export function preparePartialBoothPurchaseInput(
  input: BoothPurchaseInput,
  products: readonly FieldBoothProductGroup[],
): BoothPurchaseInput {
  const productless = !hasNamedBoothProducts(products);
  const amount = productless && input.outcome === 'unavailable' && input.amount === '0' ? '' : input.amount;
  const counts = hasPositiveBoothProductCount(input.counts, products)
    ? input.counts
    : Object.fromEntries(products.map(product => [
      product.key,
      input.outcome === 'purchased' ? productQuantityInput(input, product) : String(product.quantity),
    ]));
  return { ...input, outcome: 'partial', amount, counts };
}

export function productUnitPriceInput(input: BoothPurchaseInput, product: FieldBoothProductGroup) {
  return input.unitPrices?.[product.key] ?? (product.unitPriceMinor == null ? '' : String(product.unitPriceMinor));
}

function productNumbers(input: BoothPurchaseInput, product: FieldBoothProductGroup) {
  const count = productQuantityInput(input, product).trim();
  const price = productUnitPriceInput(input, product).trim();
  const quantity = count ? fieldInteger(count, MAX_FIELD_PRODUCT_QUANTITY) : 0;
  const actualUnitPriceMinor = price ? fieldInteger(price) : null;
  return { quantity, actualUnitPriceMinor, invalidPrice: Boolean(price && actualUnitPriceMinor === null) };
}

export function productLineTotal(input: BoothPurchaseInput, product: FieldBoothProductGroup) {
  const { quantity, actualUnitPriceMinor } = productNumbers(input, product);
  if (quantity === 0) return 0;
  if (quantity == null || actualUnitPriceMinor == null) return null;
  const total = quantity * actualUnitPriceMinor;
  return Number.isSafeInteger(total) ? total : null;
}

export function boothAmountSource(input: BoothPurchaseInput) {
  // Older drafts stored a non-empty amount only when supplied by the operator or a previous receipt.
  return input.amountSource ?? (input.amount.trim() ? 'manual' : 'products');
}

export function boothAmountInput(input: BoothPurchaseInput, products: readonly FieldBoothProductGroup[]) {
  if (boothAmountSource(input) === 'manual') return input.amount;
  if (!hasNamedBoothProducts(products)) return '';
  let total = 0;
  for (const product of products) {
    const subtotal = productLineTotal(input, product);
    if (subtotal === null || !Number.isSafeInteger(total + subtotal)) return '';
    total += subtotal;
  }
  return String(total);
}

function quantityOutcome(products: readonly FieldBoothProductGroup[], counts: Record<string,string>): BoothPurchaseInput['outcome'] {
  const values = products.map(product => fieldInteger(counts[product.key] ?? '', MAX_FIELD_PRODUCT_QUANTITY));
  if (values.every(quantity => quantity === 0)) return 'unavailable';
  return values.every((quantity, index) => quantity !== null && quantity >= products[index].quantity) ? 'purchased' : 'partial';
}

export function editBoothProduct(input: BoothPurchaseInput, products: readonly FieldBoothProductGroup[], key: string,
  field: 'quantity' | 'price', value: string): BoothPurchaseInput {
  const next: BoothPurchaseInput = { ...input, amountSource: 'products' };
  if (field === 'price') next.unitPrices = { ...input.unitPrices, [key]: value };
  else {
    const counts = Object.fromEntries(products.map(product => [product.key, productQuantityInput(input, product)]));
    counts[key] = value;
    next.outcome = quantityOutcome(products, counts);
    next.counts = counts;
  }
  next.amount = boothAmountInput(next, products);
  return next;
}

/** Apply each shared revision once. A later local choice of outcome or manual
 * amount must survive reopening, including when the same shared save is replayed. */
export function withBoothProductEdits(input: BoothPurchaseInput, products: readonly FieldBoothProductGroup[],
  edits: ReadonlyMap<string, BoothProductEdit>, baseline?: BoothPurchaseInput): BoothPurchaseInput {
  if (!edits.size && (!baseline || !input.productEditRevisions)) return input;
  const revisions = { ...input.productEditRevisions };
  let counts: Record<string,string> | undefined;
  let prices: Record<string,string> | undefined;
  let received = false;
  for (const product of products) {
    const edit = edits.get(product.key);
    const seen = { ...revisions[product.key] };
    // A rejected optimistic revision (or edits consumed in a receipt) can disappear
    // while this device's separate note/amount draft still includes the old field.
    // Rebase that field on the current recorded purchase without losing the note.
    if (seen.priceRevision !== edit?.priceRevision && (edit?.actualUnitPriceMinor !== undefined || baseline)) {
      const price = edit?.actualUnitPriceMinor !== undefined
        ? edit.actualUnitPriceMinor === null ? '' : String(edit.actualUnitPriceMinor) : productUnitPriceInput(baseline!, product);
      if (price !== productUnitPriceInput(input, product)) {
        prices ??= { ...input.unitPrices };
        prices[product.key] = price;
      }
      seen.priceRevision = edit?.priceRevision;
      received = true;
    }
    if (seen.quantityRevision !== edit?.quantityRevision && (edit?.quantity !== undefined || baseline)) {
      const quantity = edit?.quantity !== undefined ? String(edit.quantity) : productQuantityInput(baseline!, product);
      if (quantity !== productQuantityInput(input, product)) {
        counts ??= Object.fromEntries(products.map(p => [p.key, productQuantityInput(input, p)]));
        counts[product.key] = quantity;
      }
      seen.quantityRevision = edit?.quantityRevision;
      received = true;
    }
    if (seen.priceRevision || seen.quantityRevision) revisions[product.key] = seen;
    else delete revisions[product.key];
  }
  if (!received) return input;
  const next = { ...input, productEditRevisions: Object.keys(revisions).length ? revisions : undefined };
  if (prices || counts) {
    if (prices) next.unitPrices = prices;
    if (counts) { next.counts = counts; next.outcome = quantityOutcome(products, counts); }
    if (!baseline || input === baseline || boothAmountSource(input) !== 'manual') {
      next.amountSource = 'products';
      next.amount = boothAmountInput(next, products);
    }
  }
  return next;
}

/** Each tap gets one live projection for both its starting quantity and its compare-and-swap. */
export function stepBoothProductQuantity(input: BoothPurchaseInput, products: readonly FieldBoothProductGroup[],
  key: string, delta: -1 | 1, liveEdits: ReadonlyMap<string, BoothProductEdit>,
  save?: (quantity: number, expectedRevision: string | null) => string, baseline?: BoothPurchaseInput) {
  const product = products.find(item => item.key === key);
  if (!product) return;
  const current = withBoothProductEdits(input, products, liveEdits, baseline);
  const quantity = fieldInteger(productQuantityInput(current, product), MAX_FIELD_PRODUCT_QUANTITY) ?? product.quantity;
  const value = Math.max(0, Math.min(MAX_FIELD_PRODUCT_QUANTITY, quantity + delta));
  if (value === quantity) return;

  const next = editBoothProduct(current, products, key, 'quantity', String(value));
  if (save) {
    const revision = save(value, liveEdits.get(key)?.quantityRevision ?? null);
    next.productEditRevisions = { ...next.productEditRevisions,
      [key]: { ...next.productEditRevisions?.[key], quantityRevision: revision } };
  }
  return next;
}

export function boothProductSummary(rows: readonly CloudDemandTask[], workingRows: readonly CloudDemandTask[],
  states: ReadonlyMap<string, FieldTaskState>, edits: ReadonlyMap<string, BoothProductEdit>) {
  const result = new Map<string, { price: number | null; quantity: number }>();
  const working = new Set(workingRows.map(row => row.taskId));
  const olderRows = rows.filter(row => !working.has(row.taskId));
  const allProducts = fieldBoothProductGroups(rows);
  const allByName = new Map(allProducts.map(product => [product.normalizedName, product]));
  for (const part of [olderRows, workingRows]) {
    if (!part.length) continue;
    const products = part.length === rows.length ? allProducts : fieldBoothProductGroups(part);
    const saved = initialBoothPurchaseInput(part, products, states, {});
    const effective = part === workingRows ? withBoothProductEdits(saved, products, edits) : saved;
    for (const product of products) {
      const count = productQuantityInput(effective, product);
      const allProduct = allByName.get(product.normalizedName)!;
      const prior = result.get(allProduct.key);
      const partPrice = fieldInteger(productUnitPriceInput(effective, product));
      const editedPrice = part === workingRows ? edits.get(product.key)?.actualUnitPriceMinor : undefined;
      const price = editedPrice !== undefined ? editedPrice : prior ? partPrice ?? prior.price ?? allProduct.unitPriceMinor : partPrice;
      result.set(allProduct.key, { price,
        quantity: (prior?.quantity ?? 0) + (fieldInteger(count, MAX_FIELD_PRODUCT_QUANTITY) ?? product.quantity) });
    }
  }
  return result;
}

export function boothWorkingProductBounds(workingRows: readonly CloudDemandTask[],
  states: ReadonlyMap<string, FieldTaskState>, edits: ReadonlyMap<string, BoothProductEdit>): Map<string, { quantity: number; max: number }> {
  if (!workingRows.length) return new Map();
  const products = fieldBoothProductGroups(workingRows);
  const saved = initialBoothPurchaseInput(workingRows, products, states, {});
  const effective = withBoothProductEdits(saved, products, edits);
  const result = new Map<string, { quantity: number; max: number }>();
  for (const product of products) {
    const count = productQuantityInput(effective, product);
    const qty = fieldInteger(count, MAX_FIELD_PRODUCT_QUANTITY) ?? product.quantity;
    result.set(product.key, { quantity: qty, max: MAX_FIELD_PRODUCT_QUANTITY });
  }
  return result;
}

export function boothPurchaseSubmission(input: BoothPurchaseInput, products: readonly FieldBoothProductGroup[], legacyRetry = false): BoothPurchaseDraft {
  const productless = !hasNamedBoothProducts(products);
  // A hidden quantity from a previous no-stock receipt must not override the booth-level choice.
  const productInput = productless ? { ...input, counts: {} } : input;
  const quantities = products.map(product => {
    const { quantity, actualUnitPriceMinor, invalidPrice } = productNumbers(productInput, product);
    if (quantity === null) throw new Error(boothProductLabel(product) + '的实购数量须在 0 至 ' + MAX_FIELD_PRODUCT_QUANTITY + ' 之间。');
    if (invalidPrice) throw new Error(boothProductLabel(product) + '的实际单价请填写非负整数日元。');
    if (quantity && actualUnitPriceMinor !== null && productLineTotal(productInput, product) === null) throw new Error(boothProductLabel(product) + '的金额过大。');
    return { key: product.key, quantity, actualUnitPriceMinor };
  });
  if (input.outcome === 'partial') {
    if (!quantities.some(item => item.quantity > 0)) throw new Error('请填写至少一种商品的实购数量，全部没买到可选「无」。');
  }
  if (legacyRetry) {
    // An old draft may already have reached the server before its acknowledgement arrived.
    const entered = input.amount.trim();
    const amountMinor = input.outcome === 'unavailable' ? 0 : entered ? fieldInteger(entered) : null;
    if (entered && amountMinor === null) throw new Error('整摊实付请填写非负整数日元。');
    return { outcome: input.outcome, amountMinor, note: input.note.trim(), ...(input.hdImages && { hdImages: true }), images: input.images,
      products: quantities.map(({key, quantity}) => ({ key, quantity })) };
  }
  const amountSource = productless ? 'manual' : boothAmountSource(input);
  const text = (productless ? input.amount : boothAmountInput(input, products)).trim();
  const amountMinor = text ? fieldInteger(text) : productless && input.outcome === 'unavailable' ? 0 : null;
  if (amountSource === 'products' && !text && quantities.every(line => !line.quantity || line.actualUnitPriceMinor !== null)) {
    throw new Error('整摊商品合计过大。');
  }
  if (text && amountMinor === null) throw new Error('整摊实付请填写非负整数日元。');
  return { ...(input.productEditRevisions && { productEditRevisions: input.productEditRevisions }), outcome: input.outcome, products: quantities, amountMinor, amountSource, note: input.note.trim(), ...(input.hdImages && { hdImages: true }), images: input.images };
}

type StoredDraft = Omit<BoothPurchaseInput, 'images'> & {
  scope: string;
  id: string;
  imageIds: string[];
};
type StoredPhoto = { scope: string; id: string; file: File };

const db = new Dexie('stallrun-booth-purchase-drafts');
db.version(1).stores({ drafts: 'scope', photos: '[scope+id],scope' });
const drafts: Table<StoredDraft, string> = db.table('drafts');
const photos: Table<StoredPhoto, [string, string]> = db.table('photos');

export function readBoothPurchaseDraft(scope: string) {
  return db.transaction('r', drafts, photos, async () => {
    const saved = await drafts.get(scope);
    if (!saved) return;
    const photosInDraft = await photos.bulkGet(saved.imageIds.map(id => [scope, id]));
    const images = photosInDraft.map(photo => {
      if (!photo) throw new Error('购买草稿的附图暂时无法读取。');
      return { id: photo.id, file: photo.file };
    });
    return { id: saved.id, legacyRetry: saved.amountSource === undefined && saved.unitPrices === undefined, input: { outcome: saved.outcome, pendingOutcome: saved.pendingOutcome, amount: saved.amount, note: saved.note,
      hdImages: saved.hdImages, counts: saved.counts, productEditRevisions: saved.productEditRevisions, amountSource: saved.amountSource, unitPrices: saved.unitPrices ?? {}, versions: saved.versions, restoredOperationId: saved.restoredOperationId, images } };
  });
}

export function writeBoothPurchaseDraft(scope: string, id: string, input: BoothPurchaseInput, previousId?: string) {
  return db.transaction('rw', drafts, photos, async () => {
    const previous = await drafts.get(scope);
    if (previous?.id !== previousId && previous?.id !== id) throw new Error('另一页面修改了这份购买草稿，请重新打开摊位核对。');
    const { images, ...fields } = input;
    const imageIds = images.map(photo => photo.id);
    for (const photo of images) {
      if (!previous?.imageIds.includes(photo.id)) await photos.put({ scope, ...photo });
    }
    for (const oldId of previous?.imageIds ?? []) {
      if (!imageIds.includes(oldId)) await photos.delete([scope, oldId]);
    }
    await drafts.put({ scope, id, ...fields, imageIds });
  });
}

export function clearBoothPurchaseDraft(scope: string, id: string) {
  return db.transaction('rw', drafts, photos, async () => {
    const saved = await drafts.get(scope);
    if (saved?.id !== id) return;
    await photos.bulkDelete(saved.imageIds.map(photoId => [scope, photoId]));
    await drafts.delete(scope);
  });
}

/**
 * Returns true only when a persisted local booth draft carries real unsaved user edits
 * (note text, attached photos, manual amount override, or changed product quantities/prices).
 * Empty or phantom drafts created by peeking into Note/Amount or a refused submit return false
 * so quick completion can safely clear them without nagging the user.
 */
export function hasSubstantiveBoothPurchaseDraft(
  draft: BoothPurchaseInput,
  baseline: BoothPurchaseInput,
  products: readonly FieldBoothProductGroup[],
): boolean {
  if (draft.note.trim() !== baseline.note.trim()) return true;
  if (draft.images.length > 0) return true;
  const productless = !hasNamedBoothProducts(products);
  const draftSource = boothAmountSource(draft);
  if (draftSource === 'manual' && draft.amount.trim() !== baseline.amount.trim()) {
    return true;
  }
  if (!productless && baseline.amountSource === 'manual' && baseline.amount.trim() !== '' && draftSource === 'products') {
    return true;
  }
  if (productless && draft.amount.trim() !== baseline.amount.trim()) return true;
  for (const product of products) {
    if (productUnitPriceInput(draft, product).trim() !== productUnitPriceInput(baseline, product).trim()) return true;
    // Ignore the automatic 0-quantity reset produced merely by peaking into Note ('unavailable').
    if (draft.outcome !== 'unavailable'
      && productQuantityInput(draft, product).trim() !== productQuantityInput(baseline, product).trim()) {
      return true;
    }
  }
  return false;
}
