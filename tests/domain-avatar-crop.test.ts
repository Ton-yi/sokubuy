import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  AVATAR_CROP_EXPORT_MAX_EDGE,
  AVATAR_CROP_MIN_RATIO,
  assertValidAvatarImageSize,
  avatarCropBoxStyle,
  avatarCropCornerPoint,
  clampAvatarCropState,
  computeAvatarExportSize,
  computeAvatarSourceCropRect,
  createAvatarCropFromDrag,
  createCenteredAvatarCrop,
  isAnimatedImageHeader,
  isValidAvatarCropState,
  minAvatarCropSize,
  moveAvatarCrop,
  parsePersistedAvatarCropState,
  resizeAvatarCropFromCorner,
  scaleAvatarCropCentered,
  scalePersistedAvatarCropState,
  toPersistedAvatarCropState,
  type AvatarCropCorner,
  type AvatarCropState,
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

test('assertValidAvatarImageSize and minAvatarCropSize enforce positive finite sizes across tiny and huge images', () => {
  for (const invalid of [
    { width: 0, height: 100 },
    { width: 100, height: -5 },
    { width: Number.NaN, height: 100 },
    { width: Number.POSITIVE_INFINITY, height: 100 },
  ]) {
    assert.throws(() => assertValidAvatarImageSize(invalid), RangeError);
    assert.throws(() => minAvatarCropSize(invalid), RangeError);
  }

  assert.equal(minAvatarCropSize({ width: 1000, height: 1000 }), 1000 * AVATAR_CROP_MIN_RATIO);
  assert.equal(minAvatarCropSize({ width: 2000, height: 1000 }), 1000 * AVATAR_CROP_MIN_RATIO);
  assert.equal(minAvatarCropSize({ width: 200, height: 200 }), 16);
  assert.equal(minAvatarCropSize({ width: 10, height: 10 }), 2.5);
  assert.equal(minAvatarCropSize({ width: 1, height: 1 }), 1);
});

test('createAvatarCropFromDrag supports all four quadrants, clamps to bounds, and rejects tiny accidental drags', () => {
  const image = { width: 1000, height: 800 };

  // Accidental click / micro-drag below minimum size returns null
  assert.equal(createAvatarCropFromDrag(image, { x: 200, y: 200 }, { x: 200, y: 200 }), null);
  assert.equal(createAvatarCropFromDrag(image, { x: 200, y: 200 }, { x: 205, y: 210 }), null);

  // SE quadrant (right + down)
  assert.deepEqual(createAvatarCropFromDrag(image, { x: 100, y: 120 }, { x: 350, y: 260 }), {
    x: 100,
    y: 120,
    size: 250,
  });

  // SW quadrant (left + down)
  assert.deepEqual(createAvatarCropFromDrag(image, { x: 400, y: 100 }, { x: 220, y: 340 }), {
    x: 160,
    y: 100,
    size: 240,
  });

  // NE quadrant (right + up)
  assert.deepEqual(createAvatarCropFromDrag(image, { x: 200, y: 500 }, { x: 420, y: 380 }), {
    x: 200,
    y: 280,
    size: 220,
  });

  // NW quadrant (left + up)
  assert.deepEqual(createAvatarCropFromDrag(image, { x: 500, y: 500 }, { x: 320, y: 200 }), {
    x: 200,
    y: 200,
    size: 300,
  });

  // Dragging beyond image edges stays strictly in bounds and 1:1
  const clampedSe = createAvatarCropFromDrag(image, { x: 750, y: 600 }, { x: 2000, y: 2000 });
  assert.deepEqual(clampedSe, { x: 750, y: 600, size: 200 });

  const clampedNw = createAvatarCropFromDrag(image, { x: 150, y: 300 }, { x: -500, y: -500 });
  assert.deepEqual(clampedNw, { x: 0, y: 150, size: 150 });
});

test('moveAvatarCrop translates smoothly, keeps square size invariant, and never overflows image bounds', () => {
  const image = { width: 1200, height: 600 };
  const initial: AvatarCropState = { x: 100, y: 50, size: 300 };

  assert.deepEqual(moveAvatarCrop(image, initial, { x: 80, y: 40 }), { x: 180, y: 90, size: 300 });
  assert.deepEqual(moveAvatarCrop(image, initial, { x: -500, y: -500 }), { x: 0, y: 0, size: 300 });
  assert.deepEqual(moveAvatarCrop(image, initial, { x: 5000, y: 5000 }), { x: 900, y: 300, size: 300 });
  assert.deepEqual(moveAvatarCrop(image, initial, { x: Number.NaN, y: Number.POSITIVE_INFINITY }), initial);
});

test('resizeAvatarCropFromCorner keeps the opposite corner anchor strictly fixed for all 4 corners', () => {
  const image = { width: 1000, height: 1000 };
  const base: AvatarCropState = { x: 200, y: 200, size: 400 };
  const left = base.x;
  const top = base.y;
  const right = base.x + base.size;
  const bottom = base.y + base.size;

  // SE drag outward (+100, +100) keeps NW (200, 200) fixed
  const seGrow = resizeAvatarCropFromCorner(image, base, 'se', { x: right + 100, y: bottom + 100 });
  assert.deepEqual(seGrow, { x: left, y: top, size: 500 });

  // SE drag inward (-100, -100) shrinks while keeping NW fixed
  const seShrink = resizeAvatarCropFromCorner(image, base, 'se', { x: right - 100, y: bottom - 100 });
  assert.deepEqual(seShrink, { x: left, y: top, size: 300 });

  // NW drag outward (-100, -100) keeps SE (600, 600) fixed
  const nwGrow = resizeAvatarCropFromCorner(image, base, 'nw', { x: left - 100, y: top - 100 });
  assert.deepEqual(nwGrow, { x: 100, y: 100, size: 500 });
  assert.equal(nwGrow.x + nwGrow.size, right);
  assert.equal(nwGrow.y + nwGrow.size, bottom);

  // NE drag outward (+100, -100) keeps SW (200, 600) fixed
  const neGrow = resizeAvatarCropFromCorner(image, base, 'ne', { x: right + 100, y: top - 100 });
  assert.deepEqual(neGrow, { x: left, y: 100, size: 500 });
  assert.equal(neGrow.x, left);
  assert.equal(neGrow.y + neGrow.size, bottom);

  // SW drag outward (-100, +100) keeps NE (600, 200) fixed
  const swGrow = resizeAvatarCropFromCorner(image, base, 'sw', { x: left - 100, y: bottom + 100 });
  assert.deepEqual(swGrow, { x: 100, y: top, size: 500 });
  assert.equal(swGrow.x + swGrow.size, right);
  assert.equal(swGrow.y, top);

  // Dragging far past opposite anchor clamps cleanly to minSize without flipping
  const minSize = minAvatarCropSize(image);
  const corners: AvatarCropCorner[] = ['nw', 'ne', 'sw', 'se'];
  for (const corner of corners) {
    const collapsed = resizeAvatarCropFromCorner(image, base, corner, {
      x: corner.includes('w') ? 9999 : -9999,
      y: corner.includes('n') ? 9999 : -9999,
    });
    assert.equal(collapsed.size, minSize);
    assert.ok(isValidAvatarCropState(image, collapsed));
  }

  // Dragging far past outer image edge stops at boundary while preserving opposite anchor
  const seMax = resizeAvatarCropFromCorner(image, base, 'se', { x: 5000, y: 5000 });
  assert.deepEqual(seMax, { x: left, y: top, size: 800 });

  const nwMax = resizeAvatarCropFromCorner(image, base, 'nw', { x: -5000, y: -5000 });
  assert.deepEqual(nwMax, { x: 0, y: 0, size: 600 });
});

test('extreme wide panorama and tall portrait images never overflow bounds under draw, move, resize, and centered scale', () => {
  const panorama = { width: 4000, height: 200 };
  const drawnWide = createAvatarCropFromDrag(panorama, { x: 3900, y: 0 }, { x: 4500, y: 500 });
  assert.deepEqual(drawnWide, { x: 3900, y: 0, size: 100 });

  const scaledWide = scaleAvatarCropCentered(panorama, drawnWide!, 500);
  assert.equal(scaledWide.size, 200);
  assert.equal(scaledWide.x, 3800);
  assert.equal(scaledWide.y, 0);
  assert.ok(scaledWide.x >= 0 && scaledWide.x + scaledWide.size <= panorama.width);
  assert.ok(scaledWide.y >= 0 && scaledWide.y + scaledWide.size <= panorama.height);

  const tall = { width: 200, height: 4000 };
  const drawnTall = createAvatarCropFromDrag(tall, { x: 50, y: 3800 }, { x: 400, y: 4500 });
  assert.deepEqual(drawnTall, { x: 50, y: 3800, size: 150 });

  const movedTall = moveAvatarCrop(tall, drawnTall!, { x: 500, y: 500 });
  assert.deepEqual(movedTall, { x: 50, y: 3850, size: 150 });

  const resizedTall = resizeAvatarCropFromCorner(tall, movedTall, 'nw', { x: -500, y: -500 });
  assert.equal(resizedTall.size, 200);
  assert.equal(resizedTall.x, 0);
  assert.equal(resizedTall.y, 3800);
  assert.ok(resizedTall.x >= 0 && resizedTall.x + resizedTall.size <= tall.width);
  assert.ok(resizedTall.y >= 0 && resizedTall.y + resizedTall.size <= tall.height);
});

test('isValidAvatarCropState and computeAvatarSourceCropRect reject null, too-small, and out-of-bounds selections', () => {
  const image = { width: 1000, height: 800 };

  assert.equal(isValidAvatarCropState(image, null), false);
  assert.equal(isValidAvatarCropState(image, undefined), false);
  assert.equal(isValidAvatarCropState(image, { x: 0, y: 0, size: 5 }), false);
  assert.equal(isValidAvatarCropState(image, { x: 0, y: 0, size: 900 }), false);
  assert.equal(isValidAvatarCropState(image, { x: -10, y: 0, size: 200 }), false);
  assert.equal(isValidAvatarCropState(image, { x: 900, y: 0, size: 200 }), false);
  assert.equal(isValidAvatarCropState(image, { x: Number.NaN, y: 0, size: 200 }), false);
  assert.equal(isValidAvatarCropState(image, { x: 100, y: 120, size: 400 }), true);

  assert.throws(() => computeAvatarSourceCropRect(image, { x: 0, y: 0, size: 2 }), RangeError);
  assert.throws(() => computeAvatarSourceCropRect(image, { x: 850, y: 0, size: 200 }), RangeError);

  assert.deepEqual(computeAvatarSourceCropRect(image, { x: 120, y: 80, size: 500 }), {
    sx: 120,
    sy: 80,
    size: 500,
  });

  // clampAvatarCropState recovers invalid inputs safely within image bounds
  assert.deepEqual(clampAvatarCropState(image, { x: -50, y: 9999, size: 5000 }), {
    x: 0,
    y: 0,
    size: 800,
  });
});

test('avatarCropBoxStyle computes exact percentage overlays preserving 1:1 ratio on non-square images', () => {
  const landscape = { width: 2000, height: 1000 };
  assert.deepEqual(avatarCropBoxStyle(landscape, { x: 500, y: 250, size: 500 }), {
    left: '25%',
    top: '25%',
    width: '25%',
    height: '50%',
  });

  const portrait = { width: 500, height: 1000 };
  assert.deepEqual(avatarCropBoxStyle(portrait, { x: 100, y: 200, size: 250 }), {
    left: '20%',
    top: '20%',
    width: '50%',
    height: '25%',
  });
});

test('computeAvatarExportSize caps high-res output without upscaling small sources', () => {
  assert.equal(computeAvatarExportSize(1800), AVATAR_CROP_EXPORT_MAX_EDGE);
  assert.equal(computeAvatarExportSize(640), 640);
  assert.equal(computeAvatarExportSize(240), 240);
  assert.equal(computeAvatarExportSize(0.4), 1);
  assert.throws(() => computeAvatarExportSize(0), RangeError);
  assert.throws(() => computeAvatarExportSize(300, 0), RangeError);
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

test('AvatarCropPanel SSR disables confirm without initial selection, enables confirm with valid initialState, and uses pure OKLCH tokens', async () => {
  const cropCss = readFileSync(new URL('../src/components/avatar-crop-dialog.css', import.meta.url), 'utf8');
  const cropTsx = readFileSync(new URL('../src/components/AvatarCropDialog.tsx', import.meta.url), 'utf8');
  const colorLiteralPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  assert.doesNotMatch(cropCss, colorLiteralPattern, 'avatar-crop-dialog.css must contain zero hex/rgb/hsl color literals');
  assert.doesNotMatch(cropTsx, colorLiteralPattern, 'AvatarCropDialog.tsx must contain zero hex/rgb/hsl color literals');

  const mod = await server.ssrLoadModule('/src/components/AvatarCropDialog.tsx') as typeof import('../src/components/AvatarCropDialog.tsx');
  const { AvatarCropPanel, default: AvatarCropDialog } = mod;

  for (const dims of [{ width: 600, height: 600 }, { width: 1920, height: 1080 }, { width: 800, height: 1600 }]) {
    const source = {
      file: new File(['fixture'], 'portrait.png', { type: 'image/png' }),
      url: 'blob:avatar-fixture',
      width: dims.width,
      height: dims.height,
      image: {} as HTMLImageElement,
    } satisfies DecodedAvatarSource;

    // 1. Default open without initialState: no selection box, prompt visible, confirm button disabled
    const unselectedMarkup = renderToStaticMarkup(createElement(AvatarCropPanel, {
      source,
      onConfirm() {},
      onCancel() {},
    }));
    assert.ok(unselectedMarkup.includes('裁切头像'));
    assert.ok(unselectedMarkup.includes('在原图上拖动框选 1:1 正方形头像区域'));
    assert.ok(!unselectedMarkup.includes('data-crop-box'), 'must not pre-select any crop box on initial open');
    assert.match(unselectedMarkup, /<button[^>]*disabled=""[^>]*>确认裁切<\/button>/);
    assert.match(unselectedMarkup, /<button[^>]*disabled=""[^>]*aria-label="清除选区"/);

    // 2. Invalid / too-small initialState: rejected cleanly, confirm remains disabled
    const invalidInitMarkup = renderToStaticMarkup(createElement(AvatarCropPanel, {
      source,
      initialState: { x: 0, y: 0, size: 1 },
      onConfirm() {},
      onCancel() {},
    }));
    assert.ok(!invalidInitMarkup.includes('data-crop-box'));
    assert.match(invalidInitMarkup, /<button[^>]*disabled=""[^>]*>确认裁切<\/button>/);

    // 3. Valid initialState (re-open to adjust): renders selection box, 4 corner handles, circle guide, enabled confirm
    const selectedMarkup = renderToStaticMarkup(createElement(AvatarCropPanel, {
      source,
      initialState: { x: 50, y: 50, size: 300 },
      onConfirm() {},
      onCancel() {},
    }));
    assert.ok(selectedMarkup.includes('data-crop-box'));
    assert.ok(selectedMarkup.includes('avatar-crop-circle-guide'));
    assert.ok(selectedMarkup.includes('avatar-crop-grid'));
    assert.ok(selectedMarkup.includes('data-crop-handle="nw"'));
    assert.ok(selectedMarkup.includes('data-crop-handle="ne"'));
    assert.ok(selectedMarkup.includes('data-crop-handle="sw"'));
    assert.ok(selectedMarkup.includes('data-crop-handle="se"'));
    assert.ok(selectedMarkup.includes('300 × 300 px'));
    assert.doesNotMatch(selectedMarkup, /<button[^>]*disabled=""[^>]*>确认裁切<\/button>/);
    assert.match(selectedMarkup, /<button[^>]*>确认裁切<\/button>/);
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
    onAvatarUpdated() {},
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

test('createCenteredAvatarCrop and avatarCropCornerPoint support keyboard start and relative corner resize', () => {
  const landscape = { width: 1200, height: 600 };
  const centered = createCenteredAvatarCrop(landscape);
  assert.equal(centered.size, 450);
  assert.equal(centered.x, 375);
  assert.equal(centered.y, 75);
  assert.equal(isValidAvatarCropState(landscape, centered), true);

  assert.deepEqual(avatarCropCornerPoint(centered, 'nw'), { x: 375, y: 75 });
  assert.deepEqual(avatarCropCornerPoint(centered, 'ne'), { x: 825, y: 75 });
  assert.deepEqual(avatarCropCornerPoint(centered, 'sw'), { x: 375, y: 525 });
  assert.deepEqual(avatarCropCornerPoint(centered, 'se'), { x: 825, y: 525 });

  // Relative displacement by (0, 0) from handle edge keeps selection identical without jumping
  const origSe = avatarCropCornerPoint(centered, 'se');
  assert.deepEqual(resizeAvatarCropFromCorner(landscape, centered, 'se', origSe), centered);
});

test('persisted avatar crop state round-trips, validates bounds, and rescales accurately to compressed source images', () => {
  const persisted = toPersistedAvatarCropState({ x: 400, y: 200, size: 800 }, { width: 2000, height: 1000 });
  assert.deepEqual(persisted, { x: 400, y: 200, size: 800, imageWidth: 2000, imageHeight: 1000 });
  assert.deepEqual(parsePersistedAvatarCropState(persisted), persisted);

  // Rescaling onto a half-size compressed source preserves relative position and 1:1 crop box.
  const scaled = scalePersistedAvatarCropState(persisted, { width: 1000, height: 500 });
  assert.deepEqual(scaled, { x: 200, y: 100, size: 400 });
  assert.equal(isValidAvatarCropState({ width: 1000, height: 500 }, scaled), true);

  // Rejects malformed or out-of-bounds persisted objects.
  assert.equal(parsePersistedAvatarCropState(null), null);
  assert.equal(parsePersistedAvatarCropState({ x: -1, y: 0, size: 100, imageWidth: 200, imageHeight: 200 }), null);
  assert.equal(parsePersistedAvatarCropState({ x: 150, y: 0, size: 100, imageWidth: 200, imageHeight: 200 }), null);
  assert.equal(parsePersistedAvatarCropState({ x: 0, y: 0, size: 100, imageWidth: 200 }), null);
});
