import { parseCloudDemandFile, type CloudDemandFile } from './cloud-demand-file.ts';
import { buildFixtureRehearsal, type FixtureRehearsal } from './fixture-rehearsal.ts';

export const PRIVATE_REHEARSAL_FORMAT = 'stallrun.private-rehearsal.v1';
export const PRIVATE_REHEARSAL_MAX_BYTES = 32 * 1024 * 1024;
const maxImageBytes = 10 * 1024 * 1024;
const mimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);

export interface PrivateRehearsalPackage {
  format: typeof PRIVATE_REHEARSAL_FORMAT;
  title: string;
  demand: CloudDemandFile;
  images: { id: string; mimeType: string; base64: string }[];
  requestImages: { externalRequestId: string; imageIds: string[] }[];
}

function invalid(message: string): never { throw new Error(`本机演练包：${message}。`); }
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))) invalid('文件结构无效');
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > max
    || /[\u0000-\u001f\u007f]/u.test(value)) invalid(`${label}无效`);
  return value;
}
function rows(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > max) invalid(`${label}数量无效`);
  return value;
}

function imageBytes(base64: unknown, mimeType: string): Uint8Array<ArrayBuffer> {
  if (typeof base64 !== 'string' || !base64.length || base64.length > Math.ceil(maxImageBytes / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) invalid('图片编码无效');
  let decoded: string;
  try { decoded = atob(base64); } catch { invalid('图片编码无效'); }
  if (btoa(decoded) !== base64 || !decoded.length || decoded.length > maxImageBytes) invalid('每张图片须小于10 MB');
  const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
  const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n);
  const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp = bytes.length >= 12 && decoded.slice(0, 4) === 'RIFF' && decoded.slice(8, 12) === 'WEBP';
  if (!(mimeType === 'image/png' && png || mimeType === 'image/jpeg' && jpeg || mimeType === 'image/webp' && webp)) {
    invalid('图片内容与格式不符');
  }
  return bytes;
}

/** This format is deliberately separate from the shared/cloud demand import. */
export function parsePrivateRehearsalPackage(input: string): PrivateRehearsalPackage {
  if (input.length > PRIVATE_REHEARSAL_MAX_BYTES || new TextEncoder().encode(input).length > PRIVATE_REHEARSAL_MAX_BYTES) {
    invalid('文件最大为32 MB');
  }
  let value: unknown;
  try { value = JSON.parse(input.replace(/^\uFEFF/, '')); } catch { invalid('无法读取JSON'); }
  const data = object(value, ['format', 'title', 'demand', 'images', 'requestImages']);
  if (data.format !== PRIVATE_REHEARSAL_FORMAT) invalid(`请选择${PRIVATE_REHEARSAL_FORMAT}文件，不能使用云端清单`);
  const title = text(data.title, '名称', 100);
  const demand = parseCloudDemandFile(JSON.stringify(data.demand));
  if (demand.booths.some(row => row.boothImage.length || row.boothURL || row.eventDay || row.day !== 1)
    || demand.requests.some(row => row.requestImage.length)) invalid('只支持第1天的本机图片，不能含外部图片或摊位链接');
  const imageIds = new Set<string>();
  const images = rows(data.images, '图片', 10).map(value => {
    const row = object(value, ['id', 'mimeType', 'base64']);
    const id = text(row.id, '图片编号', 80);
    const mimeType = text(row.mimeType, '图片格式', 30);
    if (imageIds.has(id) || !mimeTypes.has(mimeType)) invalid('图片编号重复或格式不支持');
    imageBytes(row.base64, mimeType);
    imageIds.add(id);
    return { id, mimeType, base64: row.base64 as string };
  });
  const requestIds = new Set(demand.requests.map(row => row.externalRequestId));
  const mapped = new Set<string>(), usedImages = new Set<string>();
  const requestImages = rows(data.requestImages, '图片关联', 200).map(value => {
    const row = object(value, ['externalRequestId', 'imageIds']);
    const externalRequestId = text(row.externalRequestId, '需求编号');
    if (!requestIds.has(externalRequestId) || mapped.has(externalRequestId)) invalid('图片关联的需求重复或不存在');
    mapped.add(externalRequestId);
    const ids = rows(row.imageIds, '关联图片', 10).map(value => text(value, '图片编号', 80));
    if (new Set(ids).size !== ids.length || ids.some(id => !imageIds.has(id))) invalid('关联图片重复或不存在');
    ids.forEach(id => usedImages.add(id));
    return { externalRequestId, imageIds: ids };
  });
  if (mapped.size !== requestIds.size || usedImages.size !== imageIds.size) invalid('每条需求和每张图片都需要关联');
  return { format: PRIVATE_REHEARSAL_FORMAT, title, demand, images, requestImages };
}

export interface PrivateRehearsal {
  title: string;
  scope: string;
  fixture: FixtureRehearsal;
  release: () => void;
}

/** Image bytes remain in memory; only purchase progress uses the existing local store. */
export async function readPrivateRehearsal(file: Blob): Promise<PrivateRehearsal> {
  if (file.size > PRIVATE_REHEARSAL_MAX_BYTES) invalid('文件最大为32 MB');
  const data = parsePrivateRehearsalPackage(await file.text());
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)));
  const scope = `private-rehearsal:${[...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('')}`;
  const fixture = buildFixtureRehearsal({ ...data.demand, sourceSystem: 'stallrun-fixture' }, scope);
  const urls = new Map<string, string>();
  const release = () => { urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); };
  try {
    for (const image of data.images) {
      urls.set(image.id, URL.createObjectURL(new Blob([imageBytes(image.base64, image.mimeType)], { type: image.mimeType })));
    }
    const associations = new Map(data.requestImages.map(row => [row.externalRequestId, row.imageIds]));
    const halls = fixture.halls.map(hall => {
      const imagesByBooth = new Map<string, Set<string>>();
      for (const request of hall.initial.requests) {
        const imageIds = imagesByBooth.get(request.boothCode) ?? new Set<string>();
        for (const imageId of associations.get(request.id)!) imageIds.add(imageId);
        imagesByBooth.set(request.boothCode, imageIds);
      }
      const boothsByCode = new Map([...hall.boothsByCode].map(([code, details]) => {
        const catalogImages = [...(imagesByBooth.get(code) ?? [])].map((imageId, index) => ({
          url: urls.get(imageId)!, alt: `${data.title} · 品书图 ${index + 1}`,
        }));
        return [code, { ...details, catalogImages }] as const;
      }));
      return { ...hall, boothsByCode };
    });
    return { title: data.title, scope, fixture: { ...fixture, halls }, release };
  } catch (error) { release(); throw error; }
}
