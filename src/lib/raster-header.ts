const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

export async function readRasterHeader(blob: Blob, head?: Uint8Array) {
  const bytes = head ?? new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return readJpegHeader(blob);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fourcc = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length >= 24 && pngSignature.every((byte, index) => byte === bytes[index]) && fourcc(12) === 'IHDR') {
    return { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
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

function readExifOrientation(segment: Uint8Array): number {
  if (segment.length < 14) return 1;
  // "Exif\0\0"
  if (segment[0] !== 0x45 || segment[1] !== 0x78 || segment[2] !== 0x69 || segment[3] !== 0x66 || segment[4] !== 0 || segment[5] !== 0) {
    return 1;
  }
  const tiff = 6;
  const littleEndian = segment[tiff] === 0x49 && segment[tiff + 1] === 0x49;
  const bigEndian = segment[tiff] === 0x4d && segment[tiff + 1] === 0x4d;
  if (!littleEndian && !bigEndian) return 1;
  const view = new DataView(segment.buffer, segment.byteOffset + tiff, segment.byteLength - tiff);
  if (view.byteLength < 8 || view.getUint16(2, littleEndian) !== 42) return 1;
  const ifd0 = view.getUint32(4, littleEndian);
  if (ifd0 + 2 > view.byteLength) return 1;
  const entries = view.getUint16(ifd0, littleEndian);
  for (let n = 0; n < entries; n++) {
    const entry = ifd0 + 2 + n * 12;
    if (entry + 12 > view.byteLength) break;
    if (view.getUint16(entry, littleEndian) === 0x0112) {
      return view.getUint16(entry + 8, littleEndian);
    }
  }
  return 1;
}

// JPEG metadata segments can span many kilobytes. Skip their payloads on the way to the frame header.
async function readJpegHeader(blob: Blob) {
  let offset = 2;
  let start = 0;
  let bytes = new Uint8Array(0);
  let orientation = 1;
  while (offset + 9 <= blob.size) {
    if (offset + 9 > start + bytes.length) {
      start = offset;
      bytes = new Uint8Array(await blob.slice(start, start + 4096).arrayBuffer());
    }
    const i = offset - start;
    if (bytes[i] !== 0xff) return;
    const marker = bytes[i + 1];
    if (marker === 0xff) { offset++; continue; }
    if (marker === 0xda || marker === 0xd9) return;
    const size = bytes[i + 2] * 256 + bytes[i + 3];
    if (size < 2 || offset + 2 + size > blob.size) return;
    if (marker === 0xe1 && orientation === 1 && size >= 16) {
      const payloadLen = Math.min(size - 2, 65536);
      const exifBytes = offset + 4 + payloadLen <= start + bytes.length
        ? bytes.subarray(i + 4, i + 4 + payloadLen)
        : new Uint8Array(await blob.slice(offset + 4, offset + 4 + payloadLen).arrayBuffer());
      orientation = readExifOrientation(exifBytes);
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && size >= 8) {
      const rawWidth = bytes[i + 7] * 256 + bytes[i + 8];
      const rawHeight = bytes[i + 5] * 256 + bytes[i + 6];
      const swapped = orientation >= 5 && orientation <= 8;
      return { type: 'image/jpeg', width: swapped ? rawHeight : rawWidth, height: swapped ? rawWidth : rawHeight };
    }
    offset += 2 + size;
  }
}

const heicBrands = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);

export function hasHeicHeader(bytes: Uint8Array) {
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(4) !== 'ftyp' || bytes.length < 12) return false;
  const end = Math.min(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0), bytes.length);
  for (let offset = 8; offset + 4 <= end; offset += 4) {
    if (offset !== 12 && heicBrands.has(tag(offset))) return true;
  }
  return false;
}

// HEIF stores image spatial extents in meta/iprp/ipco/ispe boxes, separately from the compressed tiles.
export async function checkHeicExtents(blob: Blob, validate: (width: number, height: number) => void) {
  const containers = ['meta', 'iprp', 'ipco'];
  let blocks = 0;
  async function scan(start: number, end: number, depth: number) {
    for (let offset = start; offset + 8 <= end;) {
      if (++blocks > 8192) throw new Error('底图元数据超过支持范围。');
      const bytes = new Uint8Array(await blob.slice(offset, Math.min(end, offset + 28)).arrayBuffer());
      const view = new DataView(bytes.buffer);
      const type = String.fromCharCode(...bytes.subarray(4, 8));
      let size = view.getUint32(0), headerSize = 8;
      if (size === 0) size = end - offset;
      if (size === 1) {
        if (bytes.length < 16) throw new Error('底图元数据无效。');
        size = Number(view.getBigUint64(8));
        headerSize = 16;
      }
      if (size < headerSize || size > end - offset) throw new Error('底图元数据无效。');
      if (depth === containers.length && type === 'ispe') {
        if (size < headerSize + 12) throw new Error('底图元数据无效。');
        validate(view.getUint32(headerSize + 4), view.getUint32(headerSize + 8));
      } else if (type === containers[depth]) {
        await scan(offset + headerSize + (type === 'meta' ? 4 : 0), offset + size, depth + 1);
      }
      offset += size;
    }
  }
  await scan(0, blob.size, 0);
}
