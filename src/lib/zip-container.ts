const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
const DATA_DESCRIPTOR_FLAG = 0x0008;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export type ZipArchiveWriteEntry = {
  name: string;
  data: Uint8Array;
  /** Compress entry with raw DEFLATE when supported; keep false for already-compressed rasters. */
  compress?: boolean;
};

export type ZipArchiveReadEntry = {
  name: string;
  data: Uint8Array;
  compressionMethod: number;
};

export type ZipReadLimits = {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
};

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isZipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
    && (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
}

function normalizeEntryName(raw: string): string {
  const name = raw.replace(/\\/gu, '/');
  if (
    !name
    || name.startsWith('/')
    || name.endsWith('/')
    || /[\u0000-\u001f\u007f]/u.test(name)
    || name.split('/').some(segment => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error('ZIP 压缩包包含无效的文件路径。');
  }
  return name;
}

async function collectStreamBytes(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('ZIP 压缩包解压内容超过大小限制。');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function tryDeflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== 'function' || data.byteLength < 64) return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const stream = new Blob([copy]).stream().pipeThrough(cs);
    const compressed = await collectStreamBytes(stream, data.byteLength + 1024);
    return compressed.byteLength < data.byteLength ? compressed : null;
  } catch {
    return null;
  }
}

async function inflateRaw(compressed: Uint8Array, expectedSize: number, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前浏览器不支持读取压缩格式的 ZIP 模板包。');
  }
  const limit = Math.min(maxBytes, Math.max(expectedSize, 0));
  try {
    const ds = new DecompressionStream('deflate-raw');
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const stream = new Blob([copy]).stream().pipeThrough(ds);
    return await collectStreamBytes(stream, limit);
  } catch (cause) {
    if (cause instanceof Error && cause.message.includes('大小限制')) throw cause;
    throw new Error('ZIP 模板包内容损坏，无法解压读取。');
  }
}

function dosDateTime(date = new Date()): { time: number; day: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const dayOfMonth = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    day: ((year - 1980) << 9) | (month << 5) | dayOfMonth,
  };
}

export async function createZipArchive(entries: readonly ZipArchiveWriteEntry[]): Promise<Uint8Array> {
  const seen = new Set<string>();
  const prepared: {
    nameBytes: Uint8Array;
    payload: Uint8Array;
    uncompressedSize: number;
    crc: number;
    method: number;
    offset: number;
  }[] = [];

  const { time, day } = dosDateTime();
  let offset = 0;

  for (const entry of entries) {
    const name = normalizeEntryName(entry.name);
    if (seen.has(name)) throw new Error('ZIP 压缩包包含重复文件名。');
    seen.add(name);
    const nameBytes = textEncoder.encode(name);
    if (nameBytes.byteLength > 0xffff) throw new Error('ZIP 文件名过长。');
    const crc = crc32(entry.data);
    let method = METHOD_STORE;
    let payload = entry.data;
    if (entry.compress) {
      const deflated = await tryDeflateRaw(entry.data);
      if (deflated) {
        method = METHOD_DEFLATE;
        payload = deflated;
      }
    }
    prepared.push({
      nameBytes,
      payload,
      uncompressedSize: entry.data.byteLength,
      crc,
      method,
      offset,
    });
    offset += 30 + nameBytes.byteLength + payload.byteLength;
  }

  const centralDirectoryOffset = offset;
  let centralDirectorySize = 0;
  for (const item of prepared) {
    centralDirectorySize += 46 + item.nameBytes.byteLength;
  }

  const totalSize = centralDirectoryOffset + centralDirectorySize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // Local file headers + payloads.
  for (const item of prepared) {
    let p = item.offset;
    view.setUint32(p, LOCAL_FILE_HEADER_SIG, true); p += 4;
    view.setUint16(p, 20, true); p += 2; // version needed: 2.0
    view.setUint16(p, UTF8_FLAG, true); p += 2;
    view.setUint16(p, item.method, true); p += 2;
    view.setUint16(p, time, true); p += 2;
    view.setUint16(p, day, true); p += 2;
    view.setUint32(p, item.crc, true); p += 4;
    view.setUint32(p, item.payload.byteLength, true); p += 4;
    view.setUint32(p, item.uncompressedSize, true); p += 4;
    view.setUint16(p, item.nameBytes.byteLength, true); p += 2;
    view.setUint16(p, 0, true); p += 2; // extra length
    out.set(item.nameBytes, p); p += item.nameBytes.byteLength;
    out.set(item.payload, p);
  }

  // Central directory entries.
  let cd = centralDirectoryOffset;
  for (const item of prepared) {
    view.setUint32(cd, CENTRAL_DIR_HEADER_SIG, true); cd += 4;
    view.setUint16(cd, 20, true); cd += 2; // version made by
    view.setUint16(cd, 20, true); cd += 2; // version needed
    view.setUint16(cd, UTF8_FLAG, true); cd += 2;
    view.setUint16(cd, item.method, true); cd += 2;
    view.setUint16(cd, time, true); cd += 2;
    view.setUint16(cd, day, true); cd += 2;
    view.setUint32(cd, item.crc, true); cd += 4;
    view.setUint32(cd, item.payload.byteLength, true); cd += 4;
    view.setUint32(cd, item.uncompressedSize, true); cd += 4;
    view.setUint16(cd, item.nameBytes.byteLength, true); cd += 2;
    view.setUint16(cd, 0, true); cd += 2; // extra length
    view.setUint16(cd, 0, true); cd += 2; // comment length
    view.setUint16(cd, 0, true); cd += 2; // disk number
    view.setUint16(cd, 0, true); cd += 2; // internal attrs
    view.setUint32(cd, 0, true); cd += 4; // external attrs
    view.setUint32(cd, item.offset, true); cd += 4;
    out.set(item.nameBytes, cd); cd += item.nameBytes.byteLength;
  }

  // End of Central Directory record.
  view.setUint32(cd, EOCD_SIG, true); cd += 4;
  view.setUint16(cd, 0, true); cd += 2; // disk number
  view.setUint16(cd, 0, true); cd += 2; // cd start disk
  view.setUint16(cd, prepared.length, true); cd += 2;
  view.setUint16(cd, prepared.length, true); cd += 2;
  view.setUint32(cd, centralDirectorySize, true); cd += 4;
  view.setUint32(cd, centralDirectoryOffset, true); cd += 4;
  view.setUint16(cd, 0, true); // comment length

  return out;
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      const commentLength = view.getUint16(i + 20, true);
      if (i + 22 + commentLength === bytes.byteLength) return i;
    }
  }
  return -1;
}

export async function readZipArchive(bytes: Uint8Array, limits: ZipReadLimits = {}): Promise<Map<string, ZipArchiveReadEntry>> {
  const maxEntries = limits.maxEntries ?? 32;
  const maxEntryBytes = limits.maxEntryBytes ?? 22 * 1024 * 1024;
  const maxTotalBytes = limits.maxTotalBytes ?? 25 * 1024 * 1024;

  if (bytes.byteLength < 22) throw new Error('无法读取 ZIP 模板包，文件不完整。');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);
  if (eocdOffset < 0) throw new Error('无法读取 ZIP 模板包，请检查文件格式。');

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries || totalEntries === 0xffff || cdOffset === 0xffffffff) {
    throw new Error('暂不支持分卷或 Zip64 格式的模板包。');
  }
  if (totalEntries > maxEntries) throw new Error('ZIP 模板包包含过多文件，请确认这是ソクバイ导出的模板包。');
  if (cdOffset + cdSize > eocdOffset) throw new Error('ZIP 模板包目录结构损坏。');

  const result = new Map<string, ZipArchiveReadEntry>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error('ZIP 模板包目录条目无效。');
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (flags & 0x0001) throw new Error('暂不支持加密的 ZIP 模板包。');
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new Error('ZIP 模板包使用了不支持的压缩方式。');
    }

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('ZIP 模板包条目越界。');
    }
    const rawName = textDecoder.decode(bytes.subarray(cursor + 46, nameEnd));
    cursor = nameEnd + extraLen + commentLen;

    // Skip harmless directory entries (e.g. from macOS/Finder re-zipping) and __MACOSX metadata.
    if (rawName.endsWith('/') || rawName.startsWith('__MACOSX/')) continue;
    const name = normalizeEntryName(rawName);
    if (result.has(name)) throw new Error('ZIP 模板包包含重复文件条目。');

    if (uncompressedSize > maxEntryBytes || totalUncompressed + uncompressedSize > maxTotalBytes) {
      throw new Error('ZIP 模板包内容超过大小限制。');
    }

    if (localHeaderOffset + 30 > cdOffset || view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      throw new Error('ZIP 模板包本地文件头损坏。');
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) throw new Error('ZIP 模板包数据区损坏。');

    const localNameStart = localHeaderOffset + 30;
    if (view.getUint16(localHeaderOffset + 6, true) !== flags ||
        view.getUint16(localHeaderOffset + 8, true) !== method ||
        textDecoder.decode(bytes.subarray(localNameStart, localNameStart + localNameLen)) !== rawName ||
        (method === METHOD_STORE && compressedSize !== uncompressedSize)) {
      throw new Error('ZIP 模板包的文件头与目录不一致。');
    }
    // Streaming ZIP writers put these fields after the payload when bit 3 is set.
    if (!(flags & DATA_DESCRIPTOR_FLAG) && (
      view.getUint32(localHeaderOffset + 14, true) !== expectedCrc ||
      view.getUint32(localHeaderOffset + 18, true) !== compressedSize ||
      view.getUint32(localHeaderOffset + 22, true) !== uncompressedSize
    )) throw new Error('ZIP 模板包的文件校验信息与目录不一致。');

    const slice = bytes.subarray(dataStart, dataEnd);
    const data = method === METHOD_STORE
      ? slice.slice()
      : await inflateRaw(slice, uncompressedSize, Math.min(maxEntryBytes, maxTotalBytes - totalUncompressed));

    if (data.byteLength !== uncompressedSize || crc32(data) !== expectedCrc) {
      throw new Error('ZIP 模板包校验失败，文件可能已损坏。');
    }
    totalUncompressed += data.byteLength;
    result.set(name, { name, data, compressionMethod: method });
  }

  return result;
}
