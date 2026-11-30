import { isDemandPriority, type DemandPriority } from '../domain/priority.ts';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';

export const CLOUD_DEMAND_FORMAT = 'stallrun.demand-import.v2';
export const CLOUD_DEMAND_MAX_BYTES = 512 * 1024;

const maxEntries = 200;
const maxImages = 10;
const fixtureDirectory = '/fixtures/demand-import-v2';
const fixtureFile = `${fixtureDirectory}/stallrun-demand-import-v2-test.json`;
const fixtureAssetOrigin = 'https://s.bbeday.cc';
const fixtureImagePath = /^assets\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/i;
const controls = /[\u0000-\u001F\u007F]/u;
const noteControls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;
const loneSurrogate = /[\uD800-\uDFFF]/u;

export interface CloudDemandImage { url: string; alt: string }
export interface CloudDemandCustomer { customerRef: string; displayName: string }
export interface CloudDemandBooth {
  boothRef: string;
  day?: number;
  eventDay?: string;
  venueName: string;
  hallName: string;
  boothCode: string;
  boothImage: CloudDemandImage[];
  boothURL: string | null;
  boothUrl?: string | null;
  infoUrl?: string | null;
}
export interface CloudDemandBoothCustomerNote { boothRef: string; customerRef: string; note: string; images?: CloudDemandImage[] }
export interface CloudDemandRequest {
  externalRequestId: string;
  customerRef: string;
  boothRef: string;
  itemName: string;
  quantityRequested: number;
  unitLabel: string;
  maxUnitPriceMinor: number | null;
  requestImage: CloudDemandImage[];
  priority: DemandPriority;
  note: string;
}
export interface CloudDemandFile {
  format: typeof CLOUD_DEMAND_FORMAT;
  sourceSystem: string;
  currency: 'JPY';
  customers: CloudDemandCustomer[];
  booths: CloudDemandBooth[];
  boothCustomerNotes: CloudDemandBoothCustomerNote[];
  requests: CloudDemandRequest[];
}

function invalid(label: string, reason: string): never {
  throw new Error(`${label}：${reason}。`);
}

function object(value: unknown, label: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(label, '应为 JSON 对象');
  if (Object.keys(value).some(key => !keys.includes(key))) invalid(label, '包含未定义的字段');
  return value as Record<string, unknown>;
}

function entries(value: unknown, label: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(label, `应包含 ${min} 至 ${max} 项`);
  return value;
}

function text(value: unknown, label: string, max: number, allowEmpty = false, allowNewlines = false): string {
  if (typeof value !== 'string' || [...value].length > max || (!allowEmpty && !value.trim()) ||
      (allowNewlines ? noteControls : controls).test(value) || loneSurrogate.test(value)) {
    invalid(label, `应为${allowEmpty ? '可为空的' : '非空'}文本，最多 ${max} 个字符`);
  }
  return value;
}

function identifier(value: unknown, label: string, max = 200): string {
  const id = text(value, label, max);
  if (id !== id.trim()) invalid(label, '编号两端不能留空白');
  return id;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid(label, `应为 ${min} 至 ${max} 之间的整数`);
  }
  return value;
}

function calendarDay(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(label, '应为 YYYY-MM-DD');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || value.startsWith('0000')) invalid(label, '日期无效');
  return value;
}

function httpsURL(value: unknown, label: string): string {
  const raw = text(value, label, 2048);
  if (!/^https:\/\/[^/]/i.test(raw) || /[\s\\]/u.test(raw)) invalid(label, '应为完整的 HTTPS 网址');
  let url: URL;
  try { url = new URL(raw); }
  catch { invalid(label, '应为完整的 HTTPS 网址'); }
  if (url.protocol !== 'https:' || !/^[A-Za-z0-9.-]+$/.test(url.hostname) || url.username || url.password || url.href.length > 2048) {
    invalid(label, '应为使用域名或 IPv4 地址且不含登录凭据的完整 HTTPS 网址');
  }
  return url.href;
}

function boothInfoURL(value: unknown, label: string): string {
  const raw = text(value, label, 2048);
  const normalized = normalizeBoothInfoUrl(raw);
  if (!normalized) invalid(label, '应为不含登录凭据的完整 HTTP 或 HTTPS 网址');
  return normalized;
}

function resolveDemandBoothURL(row: Record<string, unknown>, label: string): string | null {
  const resolved: string[] = [];
  for (const [key, fieldLabel] of [
    ['boothURL', `${label}链接`],
    ['boothUrl', `${label}链接 boothUrl`],
    ['infoUrl', `${label}链接 infoUrl`],
  ] as const) {
    if (key in row && row[key] !== undefined && row[key] !== null) {
      resolved.push(boothInfoURL(row[key], fieldLabel));
    }
  }
  if (new Set(resolved).size > 1) {
    invalid(label, '摊位链接字段（boothURL / boothUrl / infoUrl）存在冲突');
  }
  return resolved[0] ?? null;
}

function images(value: unknown, label: string, bundled: boolean): CloudDemandImage[] {
  if (value === undefined) return [];
  return entries(value, label, 0, maxImages).map((item, index) => {
    const at = `${label}第 ${index + 1} 张`;
    const image = object(item, at, ['url', 'alt']);
    const raw = text(image.url, `${at}网址`, 2048);
    const url = bundled && fixtureImagePath.test(raw)
      ? `${fixtureAssetOrigin}${fixtureDirectory}/${raw}` : httpsURL(raw, `${at}网址`);
    return { url, alt: image.alt === undefined ? '' : text(image.alt, `${at}说明`, 200, true) };
  });
}

function ensureUnique(values: readonly string[], label: string): Set<string> {
  const unique = new Set(values);
  if (unique.size !== values.length) invalid(label, '存在重复值');
  return unique;
}

function parse(textValue: string, bundled: boolean): CloudDemandFile {
  if (textValue.length > CLOUD_DEMAND_MAX_BYTES || new TextEncoder().encode(textValue).byteLength > CLOUD_DEMAND_MAX_BYTES) {
    invalid('清单', '最大为 512 KiB');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(textValue.replace(/^\uFEFF/, '')); }
  catch { invalid('清单', '无法读取 JSON'); }
  const data = object(parsed, '清单', ['format', 'sourceSystem', 'currency', 'customers', 'booths', 'boothCustomerNotes', 'requests']);
  if (data.format !== CLOUD_DEMAND_FORMAT) invalid('清单版本', `应为 ${CLOUD_DEMAND_FORMAT}`);
  if (data.currency !== 'JPY') invalid('币种', '应为 JPY');
  const sourceSystem = identifier(data.sourceSystem, '来源系统', 80);
  if (bundled && sourceSystem !== 'stallrun-fixture') invalid('内置清单来源', '应为 stallrun-fixture');

  const customers = entries(data.customers, '客户目录', 1, maxEntries).map((item, index): CloudDemandCustomer => {
    const label = `客户第 ${index + 1} 项`;
    const row = object(item, label, ['customerRef', 'displayName']);
    return { customerRef: identifier(row.customerRef, `${label}编号`), displayName: text(row.displayName, `${label}显示名`, 200) };
  });
  const customerRefs = ensureUnique(customers.map(row => row.customerRef), '客户编号');
  const booths = entries(data.booths, '摊位目录', 1, maxEntries).map((item, index): CloudDemandBooth => {
    const label = `摊位第 ${index + 1} 项`;
    const row = object(item, label, ['boothRef', 'day', 'eventDay', 'venueName', 'hallName', 'boothCode', 'boothImage', 'boothURL', 'boothUrl', 'infoUrl']);
    if ('day' in row && 'eventDay' in row) invalid(label, '请只填写活动日序 day 或旧版活动日期 eventDay');
    const day = row.day === undefined ? undefined : integer(row.day, `${label}活动日序 day`, 1, 366);
    const eventDay = calendarDay(row.eventDay, `${label}活动日期`);
    return {
      boothRef: identifier(row.boothRef, `${label}引用`), venueName: text(row.venueName, `${label}会场名`, 200),
      ...(day ? { day } : {}), ...(eventDay ? { eventDay } : {}),
      hallName: text(row.hallName, `${label}展厅名`, 120), boothCode: text(row.boothCode, `${label}摊位号`, 80),
      boothImage: images(row.boothImage, `${label}图片`, bundled),
      boothURL: resolveDemandBoothURL(row, label),
    };
  });
  const boothRefs = ensureUnique(booths.map(row => row.boothRef), '摊位引用');
  ensureUnique(booths.map(row => JSON.stringify([row.day ?? row.eventDay, row.venueName, row.hallName, row.boothCode])), '同一天同一展厅的摊位号');

  function references(row: Record<string, unknown>, label: string) {
    const boothRef = identifier(row.boothRef, `${label}摊位引用`);
    const customerRef = identifier(row.customerRef, `${label}客户编号`);
    if (!boothRefs.has(boothRef) || !customerRefs.has(customerRef)) invalid(label, '客户或摊位引用不在目录中');
    return { boothRef, customerRef };
  }

  const requests = entries(data.requests, '需求列表', 1, maxEntries).map((item, index): CloudDemandRequest => {
    const label = `需求第 ${index + 1} 条`;
    const row = object(item, label, ['externalRequestId', 'boothRef', 'customerRef', 'itemName', 'quantityRequested', 'unitLabel',
      'maxUnitPriceMinor', 'requestImage', 'priority', 'note']);
    const priority = row.priority === undefined ? 'normal' : row.priority;
    if (!isDemandPriority(priority)) invalid(`${label}优先级`, '应为 must、high、normal、low 或 casual');
    return {
      externalRequestId: identifier(row.externalRequestId, `${label}编号`), ...references(row, label),
      itemName: text(row.itemName, `${label}商品名`, 300), quantityRequested: integer(row.quantityRequested, `${label}购买数量`, 1, 1_000_000),
      unitLabel: row.unitLabel === undefined ? '件' : text(row.unitLabel, `${label}购买单位`, 24),
      maxUnitPriceMinor: row.maxUnitPriceMinor === null ? null : integer(row.maxUnitPriceMinor, `${label}单价上限`, 0, Number.MAX_SAFE_INTEGER),
      requestImage: images(row.requestImage, `${label}图片`, bundled), priority,
      note: row.note === undefined ? '' : text(row.note, `${label}备注`, 2000, true, true),
    };
  });
  ensureUnique(requests.map(row => row.externalRequestId), '需求编号');

  const pairKey = ({ boothRef, customerRef }: { boothRef: string; customerRef: string }) => JSON.stringify([boothRef, customerRef]);
  const requestPairs = new Set(requests.map(pairKey));
  const boothCustomerNotes = (data.boothCustomerNotes === undefined ? [] : entries(data.boothCustomerNotes, '客户摊位备注', 0, maxEntries))
    .map((item, index): CloudDemandBoothCustomerNote => {
      const label = `客户摊位备注第 ${index + 1} 条`;
      const row = object(item, label, ['boothRef', 'customerRef', 'note', 'images']);
      const refs = references(row, label);
      if (!requestPairs.has(pairKey(refs))) invalid(label, '该客户在此摊位没有对应需求');
      const pictures = images(row.images, label + '附图', bundled);
      return { ...refs, note: text(row.note ?? '', label, 2000, pictures.length > 0, true), ...(pictures.length ? { images: pictures } : {}) };
    });
  ensureUnique(boothCustomerNotes.map(pairKey), '同一客户与摊位的备注');
  return { format: CLOUD_DEMAND_FORMAT, sourceSystem, currency: 'JPY', customers, booths, boothCustomerNotes, requests };
}

export function parseCloudDemandFile(textValue: string): CloudDemandFile {
  return parse(textValue, false);
}

function decode(bytes: ArrayBuffer): string {
  if (bytes.byteLength > CLOUD_DEMAND_MAX_BYTES) invalid('清单', '最大为 512 KiB');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { invalid('清单', '应使用 UTF-8 编码'); }
}

export async function readCloudDemandFile(file: Blob): Promise<CloudDemandFile> {
  if (file.size > CLOUD_DEMAND_MAX_BYTES) invalid('清单', '最大为 512 KiB');
  return parseCloudDemandFile(decode(await file.arrayBuffer()));
}

export async function loadBuiltInCloudDemandFile(signal?: AbortSignal): Promise<CloudDemandFile> {
  const response = await fetch(fixtureFile, { signal });
  if (!response.ok) invalid('内置清单', '暂时无法下载，请重试');
  return parse(decode(await response.arrayBuffer()), true);
}
