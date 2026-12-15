import { checkHeicExtents, hasHeicHeader, readRasterHeader } from './raster-header.ts';
import { prepareUploadImage } from './upload-image.ts';
import { createZipArchive, isZipMagic, readZipArchive, type ZipArchiveReadEntry } from './zip-container.ts';
import { MAP_IMAGE_MAX_EDGE, MAP_IMAGE_MAX_LONG_EDGE, MAP_IMAGE_MAX_PIXELS, serializeMapTemplateFile, validMapImageSize, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';

export type TemplateImage = { blob: Blob; name: string; width: number; height: number };
export type TemplateImportSourceFormat = 'zip' | 'v1-json' | 'plain-json';
export type InspectedTemplateImport = {
  template: MapTemplateFile;
  image?: TemplateImage;
  sourceFormat: TemplateImportSourceFormat;
  fileName: string;
  cellCount: number;
  boothCount: number;
};

const packageFormat = 'stallrun.map-template-package.v1';
const zipPackageFormat = 'stallrun.map-template-package.v2';
const maxTemplateBytes = 2 * 1024 * 1024;
export const MAP_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const maxBase64Length = Math.ceil(MAP_IMAGE_MAX_BYTES / 3) * 4;
const maxPackageBytes = maxTemplateBytes + maxBase64Length + 1024;
const maxZipBytes = maxTemplateBytes + MAP_IMAGE_MAX_BYTES + 256 * 1024;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

function extensionForMime(type: string): string {
  if (type === 'image/png') return '.png';
  if (type === 'image/jpeg') return '.jpg';
  if (type === 'image/webp') return '.webp';
  return '.bin';
}

function isRasterEntryName(name: string): boolean {
  return /\.(?:png|jpe?g|webp)$/iu.test(name);
}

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

type ZipPackageManifest = {
  format?: unknown;
  template?: unknown;
  image?: { path?: unknown; type?: unknown; name?: unknown } | null;
};

function findPackageFile(entries: Map<string, ZipArchiveReadEntry>, name: string) {
  const root = entries.get(name);
  if (root) return root;
  const matches = [...entries.values()].filter(entry => entry.name.endsWith('/' + name));
  if (matches.length > 1) throw new Error(`ZIP 模板包含多份 ${name}，请每次导入一个模板。`);
  return matches[0];
}

async function readZipTemplateImport(
  bytes: Uint8Array,
  includeImage: boolean | 'auto',
): Promise<{ template: MapTemplateFile; image?: TemplateImage; sourceFormat: 'zip' }> {
  if (bytes.byteLength > maxZipBytes) throw new Error('模板文件超过大小限制。');
  const entries = await readZipArchive(bytes, {
    maxEntries: 16,
    maxEntryBytes: MAP_IMAGE_MAX_BYTES,
    maxTotalBytes: maxTemplateBytes + MAP_IMAGE_MAX_BYTES + 64 * 1024,
  });

  let manifest: ZipPackageManifest | undefined;
  const manifestEntry = entries.has('template.json') ? entries.get('manifest.json') : findPackageFile(entries, 'manifest.json');
  const packageDir = manifestEntry?.name.slice(0, -'manifest.json'.length) ?? '';
  if (manifestEntry) {
    if (manifestEntry.data.byteLength > 64 * 1024) throw new Error('模板包清单文件过大。');
    try {
      manifest = JSON.parse(utf8Decoder.decode(manifestEntry.data).replace(/^\uFEFF/u, '')) as ZipPackageManifest;
    } catch {
      throw new Error('无法读取模板包清单文件，请检查 ZIP 内容。');
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('模板包清单无效。');
    if (manifest.format !== undefined && manifest.format !== zipPackageFormat) {
      throw new Error('不支持的模板包版本格式。');
    }
  }

  const templatePath = manifest?.template ?? 'template.json';
  const templateEntry = manifest
    ? typeof templatePath === 'string' && entries.get(packageDir + templatePath.trim())
    : findPackageFile(entries, 'template.json');
  if (!templateEntry) throw new Error('ZIP 模板包缺少指定的模板 JSON 文件。');
  if (templateEntry.data.byteLength > maxTemplateBytes) throw new Error('地图模板不能超过 2 MiB。');

  let template: unknown;
  try {
    template = JSON.parse(utf8Decoder.decode(templateEntry.data).replace(/^\uFEFF/u, ''));
  } catch {
    throw new Error('无法读取模板包中的地图模板 JSON，请检查文件格式。');
  }
  validateMapTemplateFile(template);

  if (includeImage === false) return { template, sourceFormat: 'zip' };

  const manifestImagePath = typeof manifest?.image?.path === 'string' ? manifest.image.path.trim() : undefined;
  if (manifest?.image != null && !manifestImagePath) throw new Error('模板包缺少有效的底图路径。');
  const manifestImageType = typeof manifest?.image?.type === 'string' ? manifest.image.type : undefined;
  const manifestImageName = typeof manifest?.image?.name === 'string' && manifest.image.name.trim()
    ? manifest.image.name.trim()
    : undefined;
  let imageEntry: ZipArchiveReadEntry | undefined;
  if (manifestImagePath) {
    imageEntry = entries.get(packageDir + manifestImagePath);
  } else if (manifest?.image !== null) {
    const directory = manifestEntry ? packageDir : templateEntry.name.slice(0, templateEntry.name.lastIndexOf('/') + 1);
    const rasters = [...entries.values()].filter(entry => entry.name.startsWith(directory) && isRasterEntryName(entry.name));
    const candidates = rasters.length <= 1 ? rasters : rasters.filter(entry => /(?:^|\/)background\./iu.test(entry.name));
    if (rasters.length > 1 && candidates.length !== 1) throw new Error('ZIP 模板包包含多张图片，请在清单中指定底图。');
    imageEntry = candidates[0];
  }

  if (!imageEntry) {
    if (manifestImagePath || includeImage === true) throw new Error('模板包缺少有效的底图信息。');
    return { template, sourceFormat: 'zip' };
  }
  if (!template.background || imageEntry.data.byteLength < 1 || imageEntry.data.byteLength > MAP_IMAGE_MAX_BYTES) {
    throw new Error('模板包缺少有效的底图信息。');
  }
  const imageCopy = new Uint8Array(imageEntry.data.byteLength);
  imageCopy.set(imageEntry.data);
  const imageName = template.background.name || manifestImageName || imageEntry.name.split('/').pop() || '地图底图';
  const image = await decodeRaster(new Blob([imageCopy]), imageName, manifestImageType);
  assertImageMatches(template, image);
  return { template, image, sourceFormat: 'zip' };
}

async function readTemplateImportInternal(
  file: File,
  includeImage: boolean | 'auto',
): Promise<{ template: MapTemplateFile; image?: TemplateImage; sourceFormat: TemplateImportSourceFormat }> {
  if (file.size > maxPackageBytes) throw new Error('模板文件超过大小限制。');
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (isZipMagic(head)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return readZipTemplateImport(bytes, includeImage);
  }

  let document: unknown;
  try { document = JSON.parse((await file.text()).replace(/^\uFEFF/u, '')); }
  catch { throw new Error('无法读取地图模板 JSON，请检查文件格式。'); }

  const envelope = document as { format?: unknown; template?: unknown; image?: { type?: unknown; base64?: unknown } } | null;
  if (envelope?.format !== packageFormat) {
    if (includeImage === true) throw new Error('请选择含底图的ソクバイ模板包。');
    if (file.size > maxTemplateBytes) throw new Error('地图模板不能超过 2 MiB。');
    validateMapTemplateFile(document);
    return { template: document, sourceFormat: 'plain-json' };
  }

  const template = envelope.template;
  if (new Blob([JSON.stringify(template) ?? '']).size > maxTemplateBytes) throw new Error('地图模板不能超过 2 MiB。');
  validateMapTemplateFile(template);
  if (includeImage === false) return { template, sourceFormat: 'v1-json' };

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
  return { template, image, sourceFormat: 'v1-json' };
}

export async function readTemplateImport(
  file: File,
  includeImage: boolean | 'auto' = 'auto',
): Promise<{ template: MapTemplateFile; image?: TemplateImage }> {
  const result = await readTemplateImportInternal(file, includeImage);
  return result.image ? { template: result.template, image: result.image } : { template: result.template };
}

export async function inspectTemplateImportFile(file: File): Promise<InspectedTemplateImport> {
  const result = await readTemplateImportInternal(file, 'auto');
  const cellCount = result.template.cells.length;
  const boothCount = result.template.cells.reduce((sum, cell) => sum + (cell.split === 'double' ? 2 : 1), 0);
  return {
    template: result.template,
    ...(result.image ? { image: result.image } : {}),
    sourceFormat: result.sourceFormat,
    fileName: file.name,
    cellCount,
    boothCount,
  };
}

export async function createTemplateDownload(template: MapTemplateFile, image?: TemplateImage): Promise<Blob> {
  const text = serializeMapTemplateFile(template);
  const plain = new Blob([text], { type: 'application/json' });
  if (plain.size > maxTemplateBytes) throw new Error('模板超过 2 MiB，请拆成较小的地图再导出。');
  if (!image) return plain;

  assertImageMatches(template, image);
  const verified = await decodeRaster(image.blob, image.name);
  assertImageMatches(template, verified);
  const imageBytes = new Uint8Array(await verified.blob.arrayBuffer());
  const imageEntryPath = `background${extensionForMime(verified.blob.type)}`;
  const manifestBytes = utf8Encoder.encode(JSON.stringify({
    format: zipPackageFormat,
    template: 'template.json',
    image: { path: imageEntryPath, type: verified.blob.type, name: verified.name },
  }, null, 2));
  const templateBytes = utf8Encoder.encode(text);
  const archive = await createZipArchive([
    { name: 'manifest.json', data: manifestBytes, compress: false },
    { name: 'template.json', data: templateBytes, compress: true },
    { name: imageEntryPath, data: imageBytes, compress: false },
  ]);
  const copy = new Uint8Array(archive.byteLength);
  copy.set(archive);
  return new Blob([copy], { type: 'application/zip' });
}
