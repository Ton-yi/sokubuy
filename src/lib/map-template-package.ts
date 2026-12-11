import { checkHeicExtents, hasHeicHeader, readRasterHeader } from './raster-header.ts';
import { prepareUploadImage } from './upload-image.ts';
import { MAP_IMAGE_MAX_EDGE, MAP_IMAGE_MAX_LONG_EDGE, MAP_IMAGE_MAX_PIXELS, serializeMapTemplateFile, validMapImageSize, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';

export type TemplateImage = { blob: Blob; name: string; width: number; height: number };
const packageFormat = 'stallrun.map-template-package.v1';
const maxTemplateBytes = 2 * 1024 * 1024;
export const MAP_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const maxBase64Length = Math.ceil(MAP_IMAGE_MAX_BYTES / 3) * 4;
const maxPackageBytes = maxTemplateBytes + maxBase64Length + 1024;

/**
 * Validates size and raster header dimensions without allocating a full uncompressed RGBA ImageBitmap.
 * Used for cloud-stored rasters already verified by SHA-256 to avoid multi-hundred-MB decode spikes.
 */
export async function inspectCloudRaster(blob: Blob, name: string, declaredType?: string): Promise<TemplateImage> {
  if (blob.size < 1 || blob.size > MAP_IMAGE_MAX_BYTES) throw new Error('底图不能超过 20 MiB。');
  const header = await readRasterHeader(blob);
  if (!header || (declaredType !== undefined && declaredType !== header.type)) throw new Error('底图必须是有效的 PNG、JPEG 或 WebP 图片。');
  if (!validMapImageSize(header.width, header.height)) throw new Error('底图尺寸超过支持范围。');
  const raster = blob.slice(0, blob.size, header.type);
  return { blob: raster, name, width: header.width, height: header.height };
}

export async function decodeRaster(blob: Blob, name: string, declaredType?: string): Promise<TemplateImage> {
  if (blob.size > MAP_IMAGE_MAX_BYTES) throw new Error('底图不能超过 20 MiB。');
  const header = await readRasterHeader(blob);
  if (!header || (declaredType !== undefined && declaredType !== header.type)) throw new Error('底图必须是有效的 PNG、JPEG 或 WebP 图片。');
  if (!validMapImageSize(header.width, header.height)) throw new Error('底图尺寸超过支持范围。');

  const raster = blob.slice(0, blob.size, header.type);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(raster); }
  catch { throw new Error('底图损坏或当前浏览器无法读取。'); }
  const { width, height } = bitmap;
  bitmap.close();
  if (!validMapImageSize(width, height)) throw new Error('底图尺寸超过支持范围。');
  return { blob: raster, name, width, height };
}

function checkSourceDimensions(width: number, height: number) {
  if (!width || !height || Math.max(width, height) > MAP_IMAGE_MAX_EDGE || width * height > 256 * 1024 * 1024) {
    throw new Error('底图尺寸超过支持范围。');
  }
}

export async function readTemplateImage(file: File): Promise<TemplateImage> {
  const name = [...file.name.replace(/[\u0000-\u001f\u007f]/gu, '').trim()].slice(0, 200).join('') || '地图底图';
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const header = await readRasterHeader(file, head);
  if (header) {
    const { width, height } = header;
    checkSourceDimensions(width, height);
    if (file.size <= MAP_IMAGE_MAX_BYTES && Math.max(width, height) <= MAP_IMAGE_MAX_LONG_EDGE && width * height <= MAP_IMAGE_MAX_PIXELS) {
      return decodeRaster(file, name);
    }
  } else if (hasHeicHeader(head)) {
    await checkHeicExtents(file, checkSourceDimensions);
  } else {
    throw new Error('底图必须是有效的 PNG、JPEG 或 WebP 图片。');
  }
  const prepared = await prepareUploadImage(file, { profile: 'map-master', maxBytes: MAP_IMAGE_MAX_BYTES });
  const extension = prepared.name.slice(prepared.name.lastIndexOf('.'));
  const stem = [...name.replace(/\.[^.]+$/, '')].slice(0, 200 - extension.length).join('');
  return decodeRaster(prepared, prepared.type === header?.type ? name : stem + extension);
}

function assertImageMatches(template: MapTemplateFile, image: TemplateImage) {
  if (!template.background || template.background.width !== image.width || template.background.height !== image.height) {
    throw new Error('底图尺寸与模板不符，无法保证摊位对位。');
  }
}

export async function readTemplateImport(file: File, includeImage: boolean): Promise<{ template: MapTemplateFile; image?: TemplateImage }> {
  if (file.size > maxPackageBytes) throw new Error('模板文件超过大小限制。');
  let document: unknown;
  try { document = JSON.parse((await file.text()).replace(/^\uFEFF/u, '')); }
  catch { throw new Error('无法读取地图模板 JSON，请检查文件格式。'); }

  const envelope = document as { format?: unknown; template?: unknown; image?: { type?: unknown; base64?: unknown } } | null;
  if (envelope?.format !== packageFormat) {
    if (includeImage) throw new Error('请选择含底图的ソクバイ模板包。');
    if (file.size > maxTemplateBytes) throw new Error('地图模板不能超过 2 MiB。');
    validateMapTemplateFile(document);
    return { template: document };
  }

  const template = envelope.template;
  if (new Blob([JSON.stringify(template) ?? '']).size > maxTemplateBytes) throw new Error('地图模板不能超过 2 MiB。');
  validateMapTemplateFile(template);
  if (!includeImage) return { template };

  const { type, base64 } = envelope.image ?? {};
  if (!template.background || typeof type !== 'string' || typeof base64 !== 'string' || !base64 ||
      base64.length > maxBase64Length || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(base64)) {
    throw new Error('模板包缺少有效的底图信息。');
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const byteLength = base64.length / 4 * 3 - padding;
  if (byteLength > MAP_IMAGE_MAX_BYTES) throw new Error('底图不能超过 20 MiB。');
  const bytes = new Uint8Array(byteLength);
  for (let offset = 0; offset < base64.length; offset += 32768) {
    const chunk = atob(base64.slice(offset, offset + 32768));
    const start = offset / 4 * 3;
    for (let i = 0; i < chunk.length; i++) bytes[start + i] = chunk.charCodeAt(i);
  }
  const image = await decodeRaster(new Blob([bytes]), template.background.name, type);
  assertImageMatches(template, image);
  return { template, image };
}

export async function createTemplateDownload(template: MapTemplateFile, image?: TemplateImage): Promise<Blob> {
  const text = serializeMapTemplateFile(template);
  const plain = new Blob([text], { type: 'application/json' });
  if (plain.size > maxTemplateBytes) throw new Error('模板超过 2 MiB，请拆成较小的地图再导出。');
  if (!image) return plain;

  assertImageMatches(template, image);
  const verified = await decodeRaster(image.blob, image.name);
  assertImageMatches(template, verified);
  const bytes = new Uint8Array(await verified.blob.arrayBuffer());
  let base64 = '';
  // Three-byte-aligned chunks can be encoded independently without padding between them.
  for (let offset = 0; offset < bytes.length; offset += 24576) {
    base64 += btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576)));
  }
  return new Blob([JSON.stringify({ format: packageFormat, template: JSON.parse(text), image: { type: verified.blob.type, base64 } })],
    { type: 'application/json' });
}
