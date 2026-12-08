import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  bannerCropBoxStyle, buildEventBannerPath, clampBannerCrop, createCenteredBannerCrop,
  decodeEventBannerSource, EVENT_BANNER_BUCKET, EVENT_BANNER_MAX_BYTES, EVENT_BANNER_OUTPUT_MAX_BYTES,
  eventBannerFallbackTone, eventBannerInitials, isValidEventBannerPath, moveBannerCrop,
  renderCroppedBannerFile, resizeBannerCropFromCorner, scaleBannerCropCentered,
  setEventBanner, signEventBannerPaths, uploadAndSaveEventBanner, uploadEventBanner,
} from '../src/lib/event-banner.ts';
import { loadMyAccessSpaces } from '../src/lib/access-passphrases.ts';
import { parseTeamActivityDirectory } from '../src/lib/workspace-directory.ts';
import { workspaceFromAccessSpaces } from '../src/lib/workspace-selection.ts';

const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const team = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const event = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const media = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const path = `${team}/${event}/${media}.webp`;
const otherTeamPath = path.replace(team, user);
const otherEventPath = path.replace(event, user);
const file = new File(['image'], 'photo.jpeg', { type: 'image/jpeg' });

test('banner paths are unique, lowercase and scoped to both team and event', () => {
  for (const extension of ['jpg', 'png', 'webp'] as const) {
    const built = buildEventBannerPath(team.toUpperCase(), event.toUpperCase(), extension);
    assert.ok(isValidEventBannerPath(team, event, built));
    assert.ok(built.endsWith('.' + extension));
    assert.notEqual(built, buildEventBannerPath(team, event, extension));
  }
  assert.ok(buildEventBannerPath(team, event).endsWith('.webp'));
  for (const invalid of [otherTeamPath, otherEventPath, path.toUpperCase(), path.replace(media, 'banner'),
    path + '/extra', path + '\n', path.replace('webp', 'jpeg'), ' ' + path, null, 0]) {
    assert.equal(isValidEventBannerPath(team, event, invalid), false);
  }
});

test('centered crops, movement and scaling stay within the image and retain 16:9', () => {
  const size = { width: 640, height: 480 };
  const crop = createCenteredBannerCrop(size);
  assert.deepEqual(crop, { x: 0, y: 60, width: 640, height: 360 });
  assert.deepEqual(createCenteredBannerCrop({ width: 800, height: 360 }), { ...crop, x: 80, y: 0 });
  const half = scaleBannerCropCentered(size, crop, 0.5);
  assert.deepEqual(half, { x: 160, y: 150, width: 320, height: 180 });
  assert.deepEqual(moveBannerCrop(size, half, 1000, -1000), { ...half, x: 320, y: 0 });
  assert.deepEqual(clampBannerCrop(size, { x: -8, y: 999, width: 2, height: 2 }), { x: 0, y: 426, width: 96, height: 54 });
  assert.deepEqual(bannerCropBoxStyle(size, crop), { left: '0%', top: '12.5%', width: '100%', height: '75%' });
  const empty = { width: 0, height: 0 };
  assert.deepEqual(createCenteredBannerCrop(empty), { x: 0, y: 0, width: 16, height: 9 });
  assert.deepEqual(bannerCropBoxStyle(empty, crop), { left: '0%', top: '0%', width: '100%', height: '100%' });
});

test('dragging each crop corner keeps its opposite corner fixed', () => {
  const size = { width: 640, height: 480 };
  const crop = { x: 160, y: 150, width: 320, height: 180 };
  for (const [corner, x, y, left, top] of [
    ['nw', 320, 240, 320, 240], ['ne', 320, 240, 160, 240],
    ['sw', 320, 240, 320, 150], ['se', 320, 240, 160, 150],
  ] as const) {
    assert.deepEqual(resizeBannerCropFromCorner(size, crop, corner, { x, y }), { x: left, y: top, width: 160, height: 90 });
  }
  const crossed = resizeBannerCropFromCorner(size, crop, 'nw', { x: 600, y: 400 });
  assert.equal(crossed.width, 96);
  assert.equal(crossed.height, 54);
  assert.equal(crossed.x, 480 - 96);
  assert.equal(crossed.y, 330 - 54);
});

test('fallback tones are stable across renders and initials handle Unicode and empty names', () => {
  assert.equal(eventBannerFallbackTone(event), eventBannerFallbackTone(event));
  assert.deepEqual(new Set(['a', 'b', 'c', 'd'].map(eventBannerFallbackTone)), new Set(['accent', 'info', 'ok', 'warn']));
  assert.equal(eventBannerInitials('  april '), 'A');
  assert.equal(eventBannerInitials('  🐾 集合'), '🐾');
  assert.equal(eventBannerInitials('  '), '活');
});

type EncodeCall = { type: string; quality: number; width: number; height: number };
function mockCanvas(t: TestContext, encode: (call: EncodeCall) => Blob | null) {
  const calls: EncodeCall[] = [];
  const draws: number[][] = [];
  const fills: string[] = [];
  const urls: string[] = [];
  const ctx = {
    imageSmoothingEnabled: false, imageSmoothingQuality: 'low', fillStyle: '',
    fillRect() { fills.push(this.fillStyle); },
    drawImage(_image: unknown, ...args: number[]) { draws.push(args); },
  };
  const canvas = {
    width: 0, height: 0,
    getContext(kind: string) { assert.equal(kind, '2d'); return ctx; },
    toBlob(done: (blob: Blob | null) => void, type: string, quality: number) {
      const call = { type, quality, width: this.width, height: this.height };
      calls.push(call);
      done(encode(call));
    },
  };
  class MockImage {
    naturalWidth = 2560;
    naturalHeight = 1440;
    onload?: () => void;
    set src(value: string) { urls.push(value); queueMicrotask(() => this.onload?.()); }
  }
  for (const [name, value] of Object.entries({
    Image: MockImage,
    document: { createElement(tag: string) { assert.equal(tag, 'canvas'); return canvas; } },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return { canvas, calls, fills, draws, urls, ctx };
}

const external = { width: 2560, height: 1440, url: 'blob:external', release() {} };
const fullCrop = createCenteredBannerCrop(external);
const largeBlob = new Blob([new Uint8Array(EVENT_BANNER_OUTPUT_MAX_BYTES + 1)], { type: 'image/webp' });
const smallBlob = (type: string) => new Blob(['encoded'], { type });

test('render reuses decoded pixels, lowers WebP quality and caps the output at 1280 × 720', async t => {
  const { calls, canvas, draws, urls, ctx } = mockCanvas(t, c => c.quality > 0.75 ? largeBlob : smallBlob(c.type));
  const source = await decodeEventBannerSource(file);
  try {
    const rendered = await renderCroppedBannerFile(source, fullCrop);
    assert.equal(rendered.type, 'image/webp');
    assert.equal(rendered.name, 'event-banner.webp');
    assert.ok(rendered.size > 0 && rendered.size <= EVENT_BANNER_OUTPUT_MAX_BYTES);
    assert.deepEqual(calls.map(c => c.quality), [0.88, 0.80, 0.72]);
    assert.ok(calls.every(c => c.type === 'image/webp' && c.width === 1280 && c.height === 720));
    assert.deepEqual(draws, [[0, 0, 2560, 1440, 0, 0, 1280, 720]]);
    assert.equal(ctx.imageSmoothingEnabled, true);
    assert.equal(ctx.imageSmoothingQuality, 'high');
    assert.deepEqual(urls, [source.url]);
    assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  } finally { source.release(); }
});

for (const unsupported of ['png', 'null'] as const) {
  test(`render falls back to JPEG on white when WebP encoding returns ${unsupported}`, async t => {
    const { calls, fills, urls } = mockCanvas(t, c => c.type === 'image/jpeg' ? smallBlob(c.type)
      : unsupported === 'png' ? smallBlob('image/png') : null);
    const source = { ...external, width: 320, height: 181 };
    const rendered = await renderCroppedBannerFile(source, createCenteredBannerCrop(source));
    assert.equal(rendered.name, 'event-banner.jpg');
    assert.equal(rendered.type, 'image/jpeg');
    assert.deepEqual(calls.map(c => c.type), ['image/webp', 'image/jpeg']);
    assert.ok(calls.every(c => c.width === 320 && c.height === 180));
    assert.deepEqual(fills, ['#ffffff']);
    assert.deepEqual(urls, [source.url]);
  });
}

test('render reduces resolution after exhausting quality steps and rejects exhausted encoders', async t => {
  let canFit = true;
  const { calls, canvas } = mockCanvas(t, c => canFit && c.width < 1280 ? smallBlob(c.type) : largeBlob);
  assert.ok((await renderCroppedBannerFile(external, fullCrop)).size <= EVENT_BANNER_OUTPUT_MAX_BYTES);
  assert.equal(calls[0].width, 1280);
  assert.ok(calls.at(-1)!.width < 1280);
  assert.ok(calls.every(c => c.width * 9 === c.height * 16));
  canFit = false;
  const tiny = { ...external, width: 16, height: 9 };
  await assert.rejects(renderCroppedBannerFile(tiny, createCenteredBannerCrop(tiny)), /500 KB/);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});

test('render propagates cancellation before decoding and during encoding and releases the canvas', async t => {
  const controller = new AbortController();
  const { canvas, urls } = mockCanvas(t, c => { controller.abort(); return smallBlob(c.type); });
  await assert.rejects(renderCroppedBannerFile(external, fullCrop, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(urls.length, 0);
  await assert.rejects(renderCroppedBannerFile(external, fullCrop, controller.signal), { name: 'AbortError' });
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});

type Args = Record<string, unknown>;
type Reply = { data: unknown; error: { code: string } | null; status: number };
function serviceFixture() {
  const session = { user: { id: user, is_anonymous: false }, access_token: 'test-token' };
  const authorization = 'Bearer test-token';
  const calls: string[] = [];
  const hooks = {
    rpc(name: string, args: Args): Reply {
      assert.equal(name, 'set_event_banner');
      assert.equal(args.p_team_id, team);
      assert.equal(args.p_event_id, event);
      return { data: { teamId: team, eventId: event, bannerPath: args.p_banner_path, bannerMediaId: args.p_banner_path ? media : null },
        error: null, status: 200 };
    },
    gateway(_body: Args): Args { return { mode: 'supabase_fallback' }; },
    upload(_path: string, _file: File, _options: Args) {},
    sign(paths: string[], ttl: number) {
      assert.equal(ttl, 300);
      return paths.map(p => ({ path: p, signedUrl: 'signed/' + p }));
    },
  };
  function checkHeader(name: string, value: string) {
    assert.equal(name, 'Authorization');
    assert.equal(value, authorization);
  }
  const client = {
    auth: { getSession() { calls.push('session'); return { data: { session }, error: null }; } },
    functionsUrl: 'https://example.test/functions/v1',
    functions: { invoke(name: string, request: { body: Args; headers: { Authorization: string } }) {
      assert.equal(name, 'media-storage-gateway');
      assert.equal(request.body.bucket, EVENT_BANNER_BUCKET);
      checkHeader('Authorization', request.headers.Authorization);
      calls.push(String(request.body.action));
      return { data: hooks.gateway(request.body), error: null };
    } },
    rpc(name: string, args: Args) {
      return { setHeader(key: string, value: string) {
        checkHeader(key, value);
        calls.push(name);
        const reply = hooks.rpc(name, args);
        return { ...reply, abortSignal: () => reply };
      } };
    },
    storage: { from(bucket: string) {
      assert.equal(bucket, EVENT_BANNER_BUCKET);
      return { setHeader(key: string, value: string) {
        checkHeader(key, value);
        return {
          upload(p: string, image: File, options: Args) {
            calls.push('upload'); hooks.upload(p, image, options); return { error: null };
          },
          createSignedUrls(paths: string[], ttl: number) {
            calls.push('createSignedUrls'); return { data: hooks.sign(paths, ttl), error: null };
          },
        };
      } };
    } },
  } as unknown as SupabaseClient;
  return { client, session, hooks, calls };
}

test('upload and save uses the generated path, expected MIME and pinned bearer on both transports and RPC', async () => {
  const { client, hooks, calls } = serviceFixture();
  let uploaded = '';
  hooks.upload = (p, image, options) => {
    assert.ok(isValidEventBannerPath(team, event, p));
    assert.ok(p.endsWith('.jpg'));
    assert.equal(image, file);
    assert.deepEqual(options, { contentType: 'image/jpeg', cacheControl: '3600', upsert: false });
    uploaded = p;
  };
  const saved = await uploadAndSaveEventBanner(client, user, team, event, file, new AbortController().signal);
  assert.deepEqual(saved, { teamId: team, eventId: event, bannerPath: uploaded, bannerMediaId: media });
  assert.deepEqual(calls, ['session', 'prepare_upload', 'upload', 'session', 'session', 'set_event_banner', 'session']);
});

test('upload rejects unsupported, empty and oversized files and services reject invalid scope before I/O', async () => {
  const { client, calls } = serviceFixture();
  for (const invalid of [new File(['x'], 'x.gif', { type: 'image/gif' }), new File([], 'x.png', { type: 'image/png' }),
    new File([new Uint8Array(EVENT_BANNER_MAX_BYTES + 1)], 'x.png', { type: 'image/png' })]) {
    await assert.rejects(uploadEventBanner(client, user, team, event, invalid), /JPG|5 MB/);
  }
  for (const [u, t, e] of [['bad', team, event], [user, 'bad', event], [user, team, 'bad']]) {
    await assert.rejects(uploadEventBanner(client, u, t, e, file), /标识无效/);
    await assert.rejects(setEventBanner(client, u, t, e, null), /标识无效/);
  }
  for (const invalid of ['', ' ', otherTeamPath, otherEventPath]) {
    await assert.rejects(setEventBanner(client, user, team, event, invalid), /路径无效/);
  }
  assert.deepEqual(calls, []);
});

test('set_event_banner validates successful attach, clear and every field in the response', async () => {
  const { client, hooks } = serviceFixture();
  const expected = { teamId: team, eventId: event, bannerPath: path, bannerMediaId: media };
  assert.deepEqual(await setEventBanner(client, user, team, event, path), expected);
  assert.deepEqual(await setEventBanner(client, user, team, event, null), { ...expected, bannerPath: null, bannerMediaId: null });
  for (const bad of [{ teamId: user }, { eventId: user }, { bannerPath: null }, { bannerMediaId: 'bad' }, { bannerMediaId: undefined }]) {
    hooks.rpc = () => ({ data: { ...expected, ...bad }, error: null, status: 200 });
    await assert.rejects(setEventBanner(client, user, team, event, path), /无法核对/);
  }
  for (const [code, message] of [
    ['42501', /权限/], ['22023', /尚未上传/], ['PGRST202', /迁移/], ['42883', /迁移/], ['PT409', /重试/],
  ] as const) {
    hooks.rpc = () => ({ data: null, error: { code }, status: 400 });
    await assert.rejects(setEventBanner(client, user, team, event, path), message);
  }
});

test('signing deduplicates paths and uses pinned gateway and Storage requests for mixed providers', async () => {
  const { client, hooks, calls } = serviceFixture();
  assert.deepEqual(await signEventBannerPaths(client, user, ['bad', path + '/extra']), new Map());
  assert.deepEqual(calls, []);
  const second = buildEventBannerPath(team, event, 'png');
  hooks.gateway = body => {
    assert.deepEqual(body, { action: 'sign_reads', bucket: EVENT_BANNER_BUCKET, paths: [path, second], expiresIn: 300 });
    return { urls: { [path]: 's3-url' }, fallbackPaths: [second] };
  };
  assert.deepEqual(await signEventBannerPaths(client, user, [path, 'bad', second, path]),
    new Map([[path, 's3-url'], [second, 'signed/' + second]]));
  assert.deepEqual(calls, ['session', 'sign_reads', 'createSignedUrls', 'session']);
});

for (const [name, run] of [
  ['upload', (c: SupabaseClient) => uploadEventBanner(c, user, team, event, file)],
  ['save', (c: SupabaseClient) => setEventBanner(c, user, team, event, path)],
  ['upload and save', (c: SupabaseClient) => uploadAndSaveEventBanner(c, user, team, event, file)],
  ['sign', (c: SupabaseClient) => signEventBannerPaths(c, user, [path])],
] as const) {
  test(`${name} rejects anonymous, switched and tokenless sessions and rechecks the account after I/O`, async () => {
    const { client, session, hooks, calls } = serviceFixture();
    session.user.is_anonymous = true;
    await assert.rejects(run(client), /登录/);
    session.user.is_anonymous = false;
    session.user.id = team;
    await assert.rejects(run(client), /登录/);
    session.user.id = user;
    session.access_token = ' ';
    await assert.rejects(run(client), /登录/);
    assert.deepEqual(calls, ['session', 'session', 'session']);
    session.access_token = 'test-token';
    hooks.upload = () => { session.user.id = team; };
    hooks.sign = () => { session.user.id = team; return []; };
    const originalRpc = hooks.rpc;
    hooks.rpc = (rpcName, args) => { session.user.id = team; return originalRpc(rpcName, args); };
    await assert.rejects(run(client), /登录/);
    if (name === 'upload and save') assert.ok(!calls.includes('set_event_banner'));
  });
}

test('directories accept valid, cleared and pre-migration banners and preserve field presence in the workspace', async () => {
  const { client, hooks } = serviceFixture();
  const entry = { id: event, name: 'Activity', status: 'draft', startsAt: null, canEnter: true, canManage: false,
    days: [], membershipMode: 'selected' };
  const access = { ...entry, teamId: team, teamName: 'Team', teamRole: 'member', role: 'runner',
    isGuest: false, membershipKind: 'member', privacy: 'low', canViewMemberProfiles: true, isMine: false };
  const directory = (fields: Args) => parseTeamActivityDirectory({ teamId: team, teamName: 'Team',
    teamRole: 'member', canManage: false, events: [{ ...entry, ...fields }] }, team).events[0];
  function accessResult(fields: Args) {
    hooks.rpc = name => {
      assert.equal(name, 'list_my_access_spaces');
      return { data: { teams: [], events: [{ ...access, ...fields }] }, error: null, status: 200 };
    };
    return loadMyAccessSpaces(client, user);
  }
  for (const bannerPath of [path, null, undefined]) {
    const fields = bannerPath === undefined ? {} : { bannerPath };
    const spaces = await accessResult(fields);
    for (const row of [directory(fields), spaces.events[0], workspaceFromAccessSpaces(spaces).events[0]]) {
      assert.equal(row.bannerPath, bannerPath);
      assert.equal(Object.hasOwn(row, 'bannerPath'), bannerPath !== undefined);
    }
  }
  for (const invalid of [false, '', 'photo.png', otherTeamPath, otherEventPath]) {
    assert.throws(() => directory({ bannerPath: invalid }), /目录无法核对/);
    await assert.rejects(accessResult({ bannerPath: invalid }), /活动清单资料无效/);
  }
});
