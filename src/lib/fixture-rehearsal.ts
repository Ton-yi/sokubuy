import { isDemandPriority, type DemandPriority } from '../domain/priority.ts';
import {
  BOOTH_PREFIX_CHAR_CLASS, createEventMapSnapshot, createPurchaseRequest, matchBoothLabel, normalizeBoothCodeInput, publishTemplate,
  type BoothCell, type WorkbenchState,
} from '../domain/index.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../domain/map-template-file.ts';
import {
  readActivityRehearsalBatch, seedActivityRehearsals,
  type ActivityRehearsal, type ActivityRehearsalBatchCounts, type ActivityRehearsalBatchStatus,
} from './demo-store.ts';
import { createFieldRehearsal } from './field-view.ts';

const fixtureDirectory = '/fixtures/demand-import-v2';
const fixtureEventId = 'fixture-demand-v2';
const createdAt = '2026-11-06T00:00:00.000Z';
const numbering = { format: 'hyphenated', numberWidth: 2 } as const;

export interface FixtureImage {
  url: string;
  alt: string;
}

export interface FixtureRequestDetails {
  customerRef: string;
  customerName: string;
  unitLabel: string;
  priority: DemandPriority;
  boothCustomerNote?: string;
}

export interface FixtureBoothDetails {
  catalogImages: readonly FixtureImage[];
  url?: string;
}

export interface FixtureHall extends ActivityRehearsal {
  hallName: string;
  venueName: string;
  templateFile: MapTemplateFile;
  requestsById: ReadonlyMap<string, FixtureRequestDetails>;
  boothsByCode: ReadonlyMap<string, FixtureBoothDetails>;
  initial: WorkbenchState;
}

export type FixtureStatus = ActivityRehearsalBatchStatus;

export interface FixtureRehearsal extends ActivityRehearsalBatchCounts {
  halls: readonly FixtureHall[];
}

type JsonObject = Record<string, unknown>;

function invalid(label: string): never {
  throw new Error(`内置测试清单的${label}无效。`);
}

function object(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(label);
  return value as JsonObject;
}

function rows(value: unknown, label: string): JsonObject[] {
  if (!Array.isArray(value)) invalid(label);
  return value.map(row => object(row, label));
}

function field(value: unknown, label: string, max = 200, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) invalid(label);
  return value;
}

function images(value: unknown): FixtureImage[] {
  if (value === undefined) return [];
  return rows(value, '图片列表').map(image => {
    const url = field(image.url, '图片路径');
    if (!/^assets\/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$/i.test(url)) invalid('图片路径');
    return { url: `${fixtureDirectory}/${url}`, alt: field(image.alt ?? '', '图片说明', 200, true) };
  });
}

function distinctFixtureImages(values: readonly FixtureImage[]): FixtureImage[] {
  const byURL = new Map<string, FixtureImage>();
  for (const image of values) {
    if (!byURL.has(image.url)) byURL.set(image.url, image);
  }
  return [...byURL.values()];
}

function boothLink(value: unknown): string | undefined {
  if (value == null) return undefined;
  const url = field(value, '摊位链接', 2048);
  try {
    const target = new URL(url);
    if (target.protocol === 'https:' && !target.username && !target.password) return target.href;
  } catch { /* Handled below with the same message as an unsafe scheme. */ }
  return invalid('摊位链接');
}

function demandNumber(value: unknown, label: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid(label);
  return value;
}

interface FixtureBooth extends FixtureBoothDetails {
  ref: string;
  venueName: string;
  hallName: string;
  code: string;
}

const boothCodeParts = new RegExp(String.raw`^([${BOOTH_PREFIX_CHAR_CLASS}]+)-(\d+)([ab]?)$`, 'u');

function createHallMap(booths: readonly FixtureBooth[], index: number, eventScope: string) {
  const hallId = `${eventScope}-hall-${index + 1}`;
  const cellParts = new Map<string, { prefix: string; number: number; split: BoothCell['split'] }>();
  for (const booth of booths) {
    const parts = boothCodeParts.exec(normalizeBoothCodeInput(booth.code));
    if (!parts) invalid('摊位号');
    const [, prefix, digits, suffix] = parts;
    const number = demandNumber(Number(digits), '摊位数字', 0);
    const key = `${prefix}-${number}`;
    const split = suffix ? 'double' : 'single';
    const previous = cellParts.get(key);
    if (previous && previous.split !== split) invalid('摊位分格');
    cellParts.set(key, { prefix, number, split });
  }

  const cols = 3;
  const stepY = 0.76 / Math.ceil(cellParts.size / cols);
  const cells: BoothCell[] = [...cellParts].map(([id, parts], i) => ({
    id, ...parts,
    splitDirection: parts.split === 'double' ? 'vertical' : undefined,
    geometry: { x: 0.08 + i % cols * 0.31, y: 0.13 + Math.floor(i / cols) * stepY, width: 0.22, height: stepY * 0.66 },
  }));
  const template = publishTemplate({
    id: `${hallId}-template`, name: `${booths[0].hallName} · 测试清单`, hallId, revision: 1, numbering, cells,
  }, { versionId: `${hallId}-template-v1`, publishedAt: createdAt });
  const snapshot = createEventMapSnapshot(template, { id: `${hallId}-map`, eventId: eventScope, createdAt });
  const units = booths.map(booth => matchBoothLabel(snapshot, booth.code) ?? invalid('摊位编号'));
  if (new Set(units.map(unit => unit.code)).size !== units.length) invalid('重复摊位号');
  const templateFile: MapTemplateFile = { format: MAP_TEMPLATE_FILE_FORMAT, name: template.name, cells, numbering };
  return { map: { ...snapshot, units }, templateFile };
}

/** Adapt only the packaged test data to the existing rehearsal model. */
export function buildFixtureRehearsal(value: unknown, eventScope = fixtureEventId): FixtureRehearsal {
  const data = object(value, '文件');
  if (data.format !== 'stallrun.demand-import.v2' || data.sourceSystem !== 'stallrun-fixture' || data.currency !== 'JPY') invalid('版本或来源');

  const customers = new Map<string, string>();
  for (const row of rows(data.customers, '客户列表')) {
    const ref = field(row.customerRef, '客户编号');
    if (customers.has(ref)) invalid('重复客户编号');
    customers.set(ref, field(row.displayName, '客户显示名'));
  }

  const booths = new Map<string, FixtureBooth>();
  const groups = new Map<string, FixtureBooth[]>();
  for (const row of rows(data.booths, '摊位列表')) {
    const ref = field(row.boothRef, '摊位引用');
    if (booths.has(ref)) invalid('重复摊位引用');
    const booth: FixtureBooth = {
      ref, venueName: field(row.venueName, '会场名'), hallName: field(row.hallName, '展厅名'),
      code: field(row.boothCode, '摊位号', 80), catalogImages: images(row.boothImage), url: boothLink(row.boothURL),
    };
    booths.set(ref, booth);
    const key = JSON.stringify([booth.venueName, booth.hallName]);
    const group = groups.get(key) ?? [];
    group.push(booth);
    groups.set(key, group);
  }
  if (!groups.size) invalid('摊位列表');

  const notes = new Map<string, string>();
  const noteKey = (boothRef: string, customerRef: string) => JSON.stringify([boothRef, customerRef]);
  for (const row of rows(data.boothCustomerNotes ?? [], '客户摊位备注')) {
    const boothRef = field(row.boothRef, '摊位引用'), customerRef = field(row.customerRef, '客户编号');
    const key = noteKey(boothRef, customerRef);
    if (!booths.has(boothRef) || !customers.has(customerRef) || notes.has(key)) invalid('客户摊位备注引用');
    notes.set(key, field(row.note, '客户摊位备注', 2000));
  }

  const requestRows = rows(data.requests, '需求列表');
  if (!requestRows.length || requestRows.length > 200) invalid('需求数量');
  const requestIds = new Set<string>(), requestPairs = new Set<string>();
  const requestsByBooth = new Map<string, typeof requestRows>();
  for (const row of requestRows) {
    const id = field(row.externalRequestId, '需求编号'), boothRef = field(row.boothRef, '摊位引用'), customerRef = field(row.customerRef, '客户编号');
    if (requestIds.has(id) || !booths.has(boothRef) || !customers.has(customerRef)) invalid('需求引用');
    requestIds.add(id);
    requestPairs.add(noteKey(boothRef, customerRef));
    const group = requestsByBooth.get(boothRef) ?? [];
    group.push(row);
    requestsByBooth.set(boothRef, group);
  }
  if ([...notes.keys()].some(key => !requestPairs.has(key))) invalid('客户摊位备注引用');

  const halls = [...groups.values()].map((group, index): FixtureHall => {
    const { map, templateFile } = createHallMap(group, index, eventScope);
    const details = new Map<string, FixtureRequestDetails>();
    const boothDetails = new Map<string, FixtureBoothDetails>();
    const requests = group.flatMap((booth, i) => {
      const boothCode = map.units[i].code;
      const boothRequests = requestsByBooth.get(booth.ref) ?? [];
      const catalogImages = distinctFixtureImages([...booth.catalogImages, ...boothRequests.flatMap(row => images(row.requestImage))]);
      boothDetails.set(boothCode, { catalogImages, url: booth.url });
      return boothRequests.map(row => {
        const id = field(row.externalRequestId, '需求编号'), customerRef = field(row.customerRef, '客户编号');
        const priority = row.priority ?? 'normal';
        if (!isDemandPriority(priority)) invalid('需求优先级');
        details.set(id, {
          customerRef, customerName: customers.get(customerRef)!, unitLabel: field(row.unitLabel, '购买单位', 24), priority,
          boothCustomerNote: notes.get(noteKey(booth.ref, customerRef)),
        });
        return createPurchaseRequest({
          id, eventId: map.eventId, eventMapId: map.id, hallId: map.hallId, boothCode, createdAt,
          itemName: field(row.itemName, '商品名', 300, true), quantityRequested: demandNumber(row.quantityRequested, '需求数量', 1, 1000000),
          maxUnitPriceJpy: row.maxUnitPriceMinor === null ? null : demandNumber(row.maxUnitPriceMinor, '单价上限', 0),
          note: field(row.note ?? '', '需求备注', 2000, true),
        });
      });
    });
    const initial: WorkbenchState = {
      ...createFieldRehearsal(map), requests,
      tasks: requests.map(request => ({
        id: `task:${request.id}`, requestId: request.id, assignedTo: null, executionStatus: 'assigned',
        resultStatus: 'not_recorded', exceptionFlags: [],
      })),
    };
    return {
      scope: eventScope, map, templateFile, hallName: group[0].hallName, venueName: group[0].venueName,
      requestsById: details, boothsByCode: boothDetails, initial,
    };
  });
  return { halls, hallCount: halls.length, boothCount: booths.size, requestCount: requestRows.length, customerCount: customers.size };
}

let loaded: Promise<FixtureRehearsal> | undefined;
export function loadFixtureRehearsal(): Promise<FixtureRehearsal> {
  loaded ??= fetch(`${fixtureDirectory}/stallrun-demand-import-v2-test.json`)
    .then(response => {
      if (!response.ok) throw new Error('暂时无法下载内置测试清单，请重试。');
      return response.json();
    })
    .then(buildFixtureRehearsal)
    .catch(error => { loaded = undefined; throw error; });
  return loaded;
}

export function readFixtureStatus(): Promise<FixtureStatus | null> {
  return readActivityRehearsalBatch(fixtureEventId);
}

export async function importFixture(): Promise<FixtureStatus> {
  const { halls, ...counts } = await loadFixtureRehearsal();
  return seedActivityRehearsals(fixtureEventId, halls, counts, false);
}

export async function resetFixture(): Promise<FixtureStatus> {
  const { halls, ...counts } = await loadFixtureRehearsal();
  return seedActivityRehearsals(fixtureEventId, halls, counts, true);
}
