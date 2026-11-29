// Keep small images byte-for-byte. Larger stills are sized for the field viewer before upload.
const smallImageBytes = 256 * 1024;
const longestEdge = 2048;
const heicType = 'image/heic';
const heicBrands = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const extensions: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
};
const typesByExtension = new Map(Object.entries(extensions).map(([type, extension]) => [extension, type]));
typesByExtension.set('jpeg', 'image/jpeg');
typesByExtension.set('heif', heicType);
typesByExtension.set('heic', heicType);

function mimeFromMetadata(file: File) {
  if (Object.hasOwn(extensions, file.type)) return file.type;
  if (/^image\/hei[cf](?:-sequence)?$/.test(file.type)) return heicType;
  if (!file.type || file.type === 'application/octet-stream') {
    return typesByExtension.get(file.name.split('.').pop()?.toLowerCase() ?? '');
  }
}

function detectType(file: File, header: Uint8Array) {
  const tag = (offset: number) => String.fromCharCode(...header.subarray(offset, offset + 4));
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => header[i] === byte)) return 'image/png';
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return 'image/jpeg';
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') return 'image/webp';
  if (tag(0) === 'GIF8') return 'image/gif';
  if (tag(4) === 'ftyp') {
    const end = Math.min(new DataView(header.buffer).getUint32(0), header.length);
    for (let offset = 8; offset + 4 <= end; offset += 4) {
      if (offset !== 12 && heicBrands.has(tag(offset))) return heicType;
    }
  }
  return mimeFromMetadata(file);
}

async function isStaticImage(file: File, head: Uint8Array, signal?: AbortSignal) {
  if (file.type === 'image/jpeg' || file.type === heicType) return true;
  if (file.type === 'image/webp') {
    const tag = String.fromCharCode(...head.subarray(12, 16));
    return tag === 'VP8 ' || tag === 'VP8L' || (tag === 'VP8X' && head.length >= 21 && (head[20] & 2) === 0);
  }
  if (file.type !== 'image/png') return false;
  // APNG's animation control chunk precedes the first image-data chunk.
  // Preserve files with unusually long metadata or malformed chunks rather than spending
  // an unbounded number of asynchronous reads trying to prove they are still images.
  for (let offset = 8, chunks = 0; offset + 12 <= file.size && chunks < 512; chunks++) {
    signal?.throwIfAborted();
    const chunk = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
    const type = String.fromCharCode(...chunk.subarray(4));
    if (type === 'acTL' || !/^[A-Za-z]{4}$/.test(type)) return false;
    if (type === 'IDAT') return true;
    offset += 12 + new DataView(chunk.buffer).getUint32(0);
  }
  return false;
}

async function encodeImage(file: File, maxBytes: number, outputType: string, signal?: AbortSignal, quality = 0.82) {
  const canvas = document.createElement('canvas');
  const url = URL.createObjectURL(file);
  try {
    const source = new Image();
    source.src = url;
    await source.decode();
    signal?.throwIfAborted();
    let scale = Math.min(1, longestEdge / Math.max(source.naturalWidth, source.naturalHeight));
    for (;;) {
      canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
      const context = canvas.getContext('2d', { alpha: outputType !== 'image/jpeg' });
      if (!context) throw new Error('无法创建图片画布。');
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, outputType, quality));
      signal?.throwIfAborted();
      if (!encoded?.size || !Object.hasOwn(extensions, encoded.type)) throw new Error('无法编码图片。');
      if (encoded.size <= maxBytes || (canvas.width === 1 && canvas.height === 1)) {
        const stem = file.name.replace(/\.[^.]+$/, '') || 'image';
        return new File([encoded], `${stem}.${extensions[encoded.type]}`, { type: encoded.type, lastModified: file.lastModified });
      }
      scale *= Math.min(0.75, Math.sqrt(maxBytes / encoded.size) * 0.95);
    }
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

type UploadImageOptions = {
  maxBytes: number;
  allowHeic?: boolean;
  /** Keep the caller's original MIME and filename when a storage path has already been allocated. */
  preserveType?: boolean;
  quality?: number;
};

export async function prepareUploadImage(file: File, { maxBytes, allowHeic = false, preserveType = false, quality = 0.82 }: UploadImageOptions, signal?: AbortSignal): Promise<File> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError('图片大小上限无效。');
  if (!file.size) throw new Error('收到的图片文件为空。');
  const maxSize = `${Math.round(maxBytes / 1024 / 1024)} MiB`;
  const header = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  signal?.throwIfAborted();
  const type = detectType(file, header);
  if (!type) throw new Error(`无法识别可发送的图片格式（${file.type.slice(0, 80) || '浏览器未提供类型'}）。`);
  const input = file.type === type ? file : new File([file], file.name, { type, lastModified: file.lastModified });
  const original = preserveType && file.type ? file : input;
  const mustConvert = type === heicType && !allowHeic;
  const fits = original.size <= maxBytes;
  if (!mustConvert && fits && original.size <= smallImageBytes) return original;
  if (preserveType && type === heicType) {
    if (allowHeic && fits) return original;
    throw new Error(allowHeic ? `图片超过 ${maxSize}。` : '当前上传不支持 HEIC／HEIF 图片。');
  }
  if (await isStaticImage(input, header, signal)) {
    const targetType = preserveType ? original.type : type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    try {
      const encoded = await encodeImage(input, maxBytes, targetType, signal, quality);
      if ((!preserveType || encoded.type === original.type) && encoded.size <= maxBytes && (mustConvert || encoded.size < original.size)) {
        return preserveType && encoded.name !== original.name
          ? new File([encoded], original.name, { type: encoded.type, lastModified: original.lastModified }) : encoded;
      }
    } catch {
      signal?.throwIfAborted();
      if (mustConvert) throw new Error('当前浏览器无法读取这张 HEIC／HEIF 图片。');
    }
  }
  signal?.throwIfAborted();
  if (!fits || mustConvert) throw new Error(`图片超过 ${maxSize} 或无法转换为可上传的格式。`);
  return original;
}
