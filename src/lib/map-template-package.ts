import { serializeMapTemplateFile, validMapImageSize, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';

export type TemplateImage = { blob: Blob; name: string; width: number; height: number };
const packageFormat = 'stallrun.map-template-package.v1';
const maxTemplateBytes = 2 * 1024 * 1024;
const maxImageBytes = 8 * 1024 * 1024;
const maxBase64Length = Math.ceil(maxImageBytes / 3) * 4;
const maxPackageBytes = maxTemplateBytes + maxBase64Length + 1024;
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

function rasterHeader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fourcc = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length >= 24 && pngSignature.every((byte, index) => byte === bytes[index]) && fourcc(12) === 'IHDR') {
    return { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let offset = 2; offset + 4 <= bytes.length;) {
      if (bytes[offset++] !== 0xff) break;
      while (bytes[offset] === 0xff) offset++;
      if (offset + 2 >= bytes.length) break;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      const size = view.getUint16(offset);
      if (size < 2 || offset + size > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && size >= 8) {
        return { type: 'image/jpeg', width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
      }
      offset += size;
    }
  }
  if (bytes.length >= 25 && fourcc(0) === 'RIFF' && fourcc(8) === 'WEBP') {
    const chunk = fourcc(12);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const dimension = (offset: number) => 1 + view.getUint16(offset, true) + bytes[offset + 2] * 65536;
      return { type: 'image/webp', width: dimension(24), height: dimension(27) };
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const dimensions = view.getUint32(21, true);
      return { type: 'image/webp', width: 1 + (dimensions & 0x3fff), height: 1 + ((dimensions >>> 14) & 0x3fff) };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
      return { type: 'image/webp', width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
  }
}

async function decodeRaster(blob: Blob, name: string, declaredType?: string): Promise<TemplateImage> {
  if (blob.size > maxImageBytes) throw new Error('底图不能超过 8 MiB。');
  const header = rasterHeader(new Uint8Array(await blob.arrayBuffer()));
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

export function readTemplateImage(file: File): Promise<TemplateImage> {
  const name = [...file.name.replace(/[\u0000-\u001f\u007f]/gu, '').trim()].slice(0, 200).join('') || '地图底图';
  return decodeRaster(file, name);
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
    if (includeImage) throw new Error('请选择含底图的 StallRun 模板包。');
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
  const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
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
