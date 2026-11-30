import type { TestContext } from 'node:test';

export type EncodeCall = { width: number; height: number; type: string; quality: number };

export function mockImageCodec(t: TestContext, options: {
  width: number;
  height: number;
  contextAvailable?: (width: number, height: number) => boolean;
  pixels?: (width: number, height: number) => Uint8ClampedArray;
  encode?: (call: EncodeCall) => Blob | null;
}) {
  const calls: EncodeCall[] = [];
  const analysis: number[][] = [];
  const previous = ['Image', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: class {
    naturalWidth = options.width;
    naturalHeight = options.height;
    async decode() {}
  } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement() {
      return {
        width: 0, height: 0,
        getContext() {
          if (options.contextAvailable && !options.contextAvailable(this.width, this.height)) return null;
          return {
            drawImage() {},
            getImageData(_x: number, _y: number, width: number, height: number) {
              analysis.push([width, height]);
              return { data: options.pixels?.(width, height) ?? new Uint8ClampedArray(4 * width * height) };
            },
          };
        },
        toBlob(cb: BlobCallback, type: string, quality: number) {
          const call = { width: this.width, height: this.height, type, quality };
          calls.push(call);
          cb(options.encode ? options.encode(call) : new Blob(['encoded'], { type }));
        },
      };
    },
  } });
  return { calls, analysis };
}
