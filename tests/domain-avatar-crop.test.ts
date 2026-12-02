import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  AVATAR_CROP_EXPORT_MAX_EDGE,
  AVATAR_CROP_MAX_ZOOM,
  AVATAR_CROP_MIN_ZOOM,
  avatarCropBaseDimensions,
  avatarCropImageStyle,
  avatarCropPanLimits,
  clampAvatarCropState,
  computeAvatarExportSize,
  computeAvatarSourceCropRect,
  computeWheelZoomMultiplier,
  createInitialAvatarCropState,
  isAnimatedImageHeader,
  panAvatarCrop,
  zoomAvatarCropAtPoint,
  zoomAvatarCropCentered,
  type DecodedAvatarSource,
} from '../src/lib/avatar-crop.ts';

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});

after(() => server.close());

test('avatarCropBaseDimensions normalizes short edge to 1 and rejects invalid sizes', () => {
  assert.deepEqual(avatarCropBaseDimensions({ width: 800, height: 800 }), { width: 1, height: 1 });
  assert.deepEqual(avatarCropBaseDimensions({ width: 2000, height: 1000 }), { width: 2, height: 1 });
  assert.deepEqual(avatarCropBaseDimensions({ width: 600, height: 1500 }), { width: 1, height: 2.5 });
  for (const invalid of [
    { width: 0, height: 100 },
    { width: 100, height: -5 },
    { width: Number.NaN, height: 100 },
    { width: Number.POSITIVE_INFINITY, height: 100 },
  ]) {
    assert.throws(() => avatarCropBaseDimensions(invalid), RangeError);
  }
});

test('clampAvatarCropState bounds zoom and pan so the image always covers the 1:1 crop box', () => {
  const square = { width: 1000, height: 1000 };
  assert.deepEqual(avatarCropPanLimits(square, 1), { maxOffsetX: 0, maxOffsetY: 0 });
  assert.deepEqual(clampAvatarCropState(square, { zoom: 0.2, offsetX: 5, offsetY: -5 }), {
    zoom: AVATAR_CROP_MIN_ZOOM,
    offsetX: 0,
    offsetY: 0,
  });

  const landscape = { width: 2000, height: 1000 };
  assert.deepEqual(avatarCropPanLimits(landscape, 1), { maxOffsetX: 0.5, maxOffsetY: 0 });
  assert.deepEqual(clampAvatarCropState(landscape, { zoom: 1, offsetX: 2, offsetY: 1 }), {
    zoom: 1,
    offsetX: 0.5,
    offsetY: 0,
  });

  const portrait = { width: 1000, height: 2500 };
  assert.deepEqual(avatarCropPanLimits(portrait, 2), { maxOffsetX: 0.5, maxOffsetY: 2 });
  assert.deepEqual(clampAvatarCropState(portrait, { zoom: 99, offsetX: Number.NaN, offsetY: -100 }), {
    zoom: AVATAR_CROP_MAX_ZOOM,
    offsetX: 0,
    offsetY: -5.75,
  });
});

test('panAvatarCrop translates by viewport units and clamps against edge gaps', () => {
  const landscape = { width: 2000, height: 1000 };
  const initial = createInitialAvatarCropState();
  const moved = panAvatarCrop(landscape, initial, { x: 80, y: 50 }, 320);
  assert.equal(moved.zoom, 1);
  assert.ok(Math.abs(moved.offsetX - 0.25) < 1e-9);
  assert.equal(moved.offsetY, 0);

  const clamped = panAvatarCrop(landscape, moved, { x: 500, y: -500 }, 320);
  assert.deepEqual(clamped, { zoom: 1, offsetX: 0.5, offsetY: 0 });

  assert.deepEqual(panAvatarCrop(landscape, moved, { x: 100, y: 100 }, 0), moved);
});

test('zoomAvatarCropAtPoint keeps focal pixel stationary for wheel zoom and follows pinch midpoint', () => {
  const square = { width: 1200, height: 1200 };
  const viewport = 300;
  const start = { zoom: 2, offsetX: 0.1, offsetY: -0.05 };
  const cursor = { x: 210, y: 90 }; // norm = (0.2, -0.2)

  // Compute source coordinate under cursor before zoom
  const normBeforeX = cursor.x / viewport - 0.5;
  const normBeforeY = cursor.y / viewport - 0.5;
  const imgBeforeX = (normBeforeX - start.offsetX) / start.zoom;
  const imgBeforeY = (normBeforeY - start.offsetY) / start.zoom;

  const afterWheel = zoomAvatarCropAtPoint(square, start, 3, cursor, cursor, viewport);
  const imgAfterX = (normBeforeX - afterWheel.offsetX) / afterWheel.zoom;
  const imgAfterY = (normBeforeY - afterWheel.offsetY) / afterWheel.zoom;
  assert.ok(Math.abs(imgBeforeX - imgAfterX) < 1e-9);
  assert.ok(Math.abs(imgBeforeY - imgAfterY) < 1e-9);

  // Two-finger pinch with midpoint shift from (150, 150) to (180, 120)
  const fromMid = { x: 150, y: 150 };
  const toMid = { x: 180, y: 120 };
  const afterPinch = zoomAvatarCropAtPoint(square, start, 2.5, fromMid, toMid, viewport);
  const expectedOffsetX = (toMid.x / viewport - 0.5) - ((fromMid.x / viewport - 0.5) - start.offsetX) * (2.5 / 2);
  const expectedOffsetY = (toMid.y / viewport - 0.5) - ((fromMid.y / viewport - 0.5) - start.offsetY) * (2.5 / 2);
  assert.ok(Math.abs(afterPinch.offsetX - expectedOffsetX) < 1e-9);
  assert.ok(Math.abs(afterPinch.offsetY - expectedOffsetY) < 1e-9);

  // Zooming back to 1x clamps cleanly back to center with no gap
  const zoomedOut = zoomAvatarCropCentered(square, afterPinch, 1);
  assert.deepEqual(zoomedOut, { zoom: 1, offsetX: 0, offsetY: 0 });
});

test('computeWheelZoomMultiplier scales smoothly across pixel, line, page and ctrl-pinch events', () => {
  assert.equal(computeWheelZoomMultiplier(0), 1);
  assert.equal(computeWheelZoomMultiplier(Number.NaN), 1);
  assert.ok(computeWheelZoomMultiplier(-100, 0, false) > 1);
  assert.ok(computeWheelZoomMultiplier(100, 0, false) < 1);
  assert.ok(computeWheelZoomMultiplier(-10, 0, true) > computeWheelZoomMultiplier(-10, 0, false));
  assert.ok(computeWheelZoomMultiplier(-3, 1, false) > 1);
  assert.ok(computeWheelZoomMultiplier(1, 2, false) < 1);
});

test('computeAvatarSourceCropRect maps square, landscape, portrait and zoomed states strictly in bounds', () => {
  const square = { width: 1000, height: 1000 };
  assert.deepEqual(computeAvatarSourceCropRect(square, createInitialAvatarCropState()), {
    sx: 0,
    sy: 0,
    size: 1000,
  });

  const landscape = { width: 2000, height: 1000 };
  assert.deepEqual(computeAvatarSourceCropRect(landscape, { zoom: 1, offsetX: 0, offsetY: 0 }), {
    sx: 500,
    sy: 0,
    size: 1000,
  });
  assert.deepEqual(computeAvatarSourceCropRect(landscape, { zoom: 1, offsetX: 0.5, offsetY: 0 }), {
    sx: 0,
    sy: 0,
    size: 1000,
  });
  assert.deepEqual(computeAvatarSourceCropRect(landscape, { zoom: 1, offsetX: -0.5, offsetY: 0 }), {
    sx: 1000,
    sy: 0,
    size: 1000,
  });

  const portrait = { width: 1000, height: 2000 };
  const zoomedBottomRight = computeAvatarSourceCropRect(portrait, { zoom: 2, offsetX: -99, offsetY: -99 });
  assert.equal(zoomedBottomRight.size, 500);
  assert.equal(zoomedBottomRight.sx, 500);
  assert.equal(zoomedBottomRight.sy, 1500);
  assert.ok(zoomedBottomRight.sx >= 0 && zoomedBottomRight.sx + zoomedBottomRight.size <= portrait.width);
  assert.ok(zoomedBottomRight.sy >= 0 && zoomedBottomRight.sy + zoomedBottomRight.size <= portrait.height);
});

test('computeAvatarExportSize caps high-res output without upscaling small sources', () => {
  assert.equal(computeAvatarExportSize(1800), AVATAR_CROP_EXPORT_MAX_EDGE);
  assert.equal(computeAvatarExportSize(640), 640);
  assert.equal(computeAvatarExportSize(240), 240);
  assert.equal(computeAvatarExportSize(0.4), 1);
  assert.throws(() => computeAvatarExportSize(0), RangeError);
  assert.throws(() => computeAvatarExportSize(300, 0), RangeError);
});

test('avatarCropImageStyle matches normalized cover geometry and viewport transform', () => {
  const style = avatarCropImageStyle({ width: 2000, height: 1000 }, { zoom: 2, offsetX: 0.25, offsetY: -0.1 }, 300);
  assert.equal(style.width, '200%');
  assert.equal(style.height, '100%');
  assert.equal(style.transform, 'translate3d(calc(-50% + 75px), calc(-50% + -30px), 0) scale(2)');
});

test('isAnimatedImageHeader detects animated GIF, WebP VP8X and APNG while ignoring static formats', () => {
  const ascii = (text: string) => Uint8Array.from([...text].map(ch => ch.charCodeAt(0)));

  assert.equal(isAnimatedImageHeader(ascii('GIF89a')), true);
  assert.equal(isAnimatedImageHeader(ascii('GIF87a')), true);

  const webpAnim = new Uint8Array(24);
  webpAnim.set(ascii('RIFF'), 0);
  webpAnim.set(ascii('WEBP'), 8);
  webpAnim.set(ascii('VP8X'), 12);
  webpAnim[20] = 0x02;
  assert.equal(isAnimatedImageHeader(webpAnim), true);

  const webpStill = webpAnim.slice();
  webpStill[20] = 0x10;
  assert.equal(isAnimatedImageHeader(webpStill), false);

  const pngSig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const makeChunk = (type: string, len = 0) => {
    const out = new Uint8Array(12 + len);
    new DataView(out.buffer).setUint32(0, len);
    out.set(ascii(type), 4);
    return out;
  };
  const apng = new Uint8Array([
    ...pngSig,
    ...makeChunk('IHDR', 13),
    ...makeChunk('acTL', 8),
    ...makeChunk('IDAT', 4),
  ]);
  const staticPng = new Uint8Array([
    ...pngSig,
    ...makeChunk('IHDR', 13),
    ...makeChunk('IDAT', 4),
  ]);
  assert.equal(isAnimatedImageHeader(apng), true);
  assert.equal(isAnimatedImageHeader(staticPng), false);
  assert.equal(isAnimatedImageHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), false);
});

test('AvatarCropPanel and AvatarCropDialog render cleanly under SSR for both square and wide images', async () => {
  const mod = await server.ssrLoadModule('/src/components/AvatarCropDialog.tsx') as typeof import('../src/components/AvatarCropDialog.tsx');
  const { AvatarCropPanel, default: AvatarCropDialog } = mod;

  for (const dims of [{ width: 600, height: 600 }, { width: 1920, height: 1080 }]) {
    const source = {
      file: new File(['fixture'], 'portrait.png', { type: 'image/png' }),
      url: 'blob:avatar-fixture',
      width: dims.width,
      height: dims.height,
      image: {} as HTMLImageElement,
    } satisfies DecodedAvatarSource;

    const markup = renderToStaticMarkup(createElement(AvatarCropPanel, {
      source,
      onConfirm() {},
      onCancel() {},
    }));
    assert.ok(markup.includes('裁切头像'));
    assert.ok(markup.includes('1:1 正方形头像'));
    assert.ok(markup.includes('role="application"'));
    assert.ok(markup.includes('type="range"'));
    assert.ok(markup.includes('aria-label="缩放比例"'));
    assert.ok(markup.includes('100%'));
    assert.ok(markup.includes('确认裁切'));
    assert.ok(markup.includes('取消'));
    assert.ok(markup.includes('重置'));
  }

  const closedDialogMarkup = renderToStaticMarkup(createElement(AvatarCropDialog, {
    open: false,
    source: undefined,
    onOpenChange() {},
    onConfirm() {},
  }));
  assert.equal(closedDialogMarkup, '');
});

test('PersonalProfile and ImageUpload render cleanly under SSR with customized props', async () => {
  const profileMod = await server.ssrLoadModule('/src/components/PersonalProfile.tsx') as typeof import('../src/components/PersonalProfile.tsx');
  const uploadMod = await server.ssrLoadModule('/src/components/ImageUpload.tsx') as typeof import('../src/components/ImageUpload.tsx');

  const client = {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  } as unknown as SupabaseClient;
  const user = {
    id: '10000000-0000-4000-8000-000000000001',
    email: 'runner@example.test',
    user_metadata: { display_name: 'Alice' },
  } as unknown as User;

  const profileMarkup = renderToStaticMarkup(createElement(profileMod.default, {
    client,
    user,
    onUpdated() {},
  }));
  assert.ok(profileMarkup.includes('个人档案'));
  assert.ok(profileMarkup.includes('Alice'));
  assert.ok(profileMarkup.includes('编辑资料'));

  const uploadMarkup = renderToStaticMarkup(createElement(uploadMod.default, {
    onFile() {},
    dropLabel: '拖拽头像图片到此处，或点击上传',
    pastePlaceholder: '点击此处，粘贴头像截图',
    className: 'custom-avatar-upload',
  }));
  assert.ok(uploadMarkup.includes('image-upload custom-avatar-upload'));
  assert.ok(uploadMarkup.includes('拖拽头像图片到此处，或点击上传'));
  assert.ok(uploadMarkup.includes('点击此处，粘贴头像截图'));
});
