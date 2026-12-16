import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  cloneDualAspectBannerCrop,
  createDefaultDualBannerCrop,
  cropToCssImageTransform,
  dualAspectBannerCropsEqual,
  isValidDualAspectBannerCrop,
  isValidNormCropRect,
  LANDSCAPE_ASPECT,
  moveNormCrop,
  PORTRAIT_ASPECT,
  scaleNormCropCentered,
  type DualAspectBannerCrop,
} from '../src/lib/dual-aspect-crop.ts';
import * as uxLabCrop from '../src/lib/ux-lab-crop.ts';
import {
  EVENT_OFFICIAL_URL_MAX_LENGTH,
  isValidEventOfficialUrl,
  normalizeEventOfficialUrl,
  setEventOfficialUrl,
} from '../src/lib/event-official-url.ts';
import {
  EVENT_BANNER_BUCKET,
  EVENT_BANNER_MASTER_MAX_BYTES,
  renderBannerMasterFile,
  setEventBannerWithCrop,
  uploadAndSaveDualAspectEventBanner,
} from '../src/lib/event-banner.ts';
import { loadMyAccessSpaces } from '../src/lib/access-passphrases.ts';
import { parseTeamActivityDirectory } from '../src/lib/workspace-directory.ts';
import { workspaceFromAccessSpaces } from '../src/lib/workspace-selection.ts';
import { evaluateActivityCreateWizard, hasActivityCreateDraft } from '../src/lib/activity-create-wizard.ts';
import { defaultActivityInitialPortalDefaults } from '../src/lib/activity-lifecycle.ts';
import { emptyActivityLocations } from '../src/lib/activity-locations.ts';

const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const team = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const event = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const media = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const bannerPath = `${team}/${event}/${media}.webp`;
const validCrop: DualAspectBannerCrop = {
  landscape: { x: 0, y: 0.125, width: 1, height: 0.75 },
  portrait: { x: 0.25, y: 0, width: 0.5, height: 1 },
};

test('ux-lab-crop cleanly re-exports dual-aspect-crop primitives', () => {
  assert.equal(uxLabCrop.LANDSCAPE_ASPECT, LANDSCAPE_ASPECT);
  assert.equal(uxLabCrop.PORTRAIT_ASPECT, PORTRAIT_ASPECT);
  assert.equal(uxLabCrop.createDefaultDualBannerCrop, createDefaultDualBannerCrop);
  assert.equal(uxLabCrop.cropToCssImageTransform, cropToCssImageTransform);
});

test('dual-aspect crop validators match Postgres bounds and reject malformed inputs', () => {
  const generated = createDefaultDualBannerCrop({ width: 1600, height: 1200 });
  assert.equal(isValidDualAspectBannerCrop(generated), true);
  assert.equal(isValidDualAspectBannerCrop(validCrop), true);
  assert.deepEqual(cloneDualAspectBannerCrop(validCrop), validCrop);
  assert.notEqual(cloneDualAspectBannerCrop(validCrop).landscape, validCrop.landscape);

  const moved = moveNormCrop({ width: 1600, height: 1200 }, generated.landscape, 0.2, -0.1, LANDSCAPE_ASPECT);
  assert.equal(isValidNormCropRect(moved), true);
  const scaled = scaleNormCropCentered({ width: 1600, height: 1200 }, generated.portrait, 0.7, PORTRAIT_ASPECT);
  assert.equal(isValidNormCropRect(scaled), true);

  for (const invalid of [
    null,
    undefined,
    [],
    {},
    { landscape: validCrop.landscape },
    { ...validCrop, extra: {} },
    { landscape: { ...validCrop.landscape, x: -0.01 }, portrait: validCrop.portrait },
    { landscape: { ...validCrop.landscape, width: 0 }, portrait: validCrop.portrait },
    { landscape: { ...validCrop.landscape, x: 0.6, width: 0.5 }, portrait: validCrop.portrait },
    { landscape: validCrop.landscape, portrait: { ...validCrop.portrait, y: 0.7, height: 0.4 } },
    { landscape: { ...validCrop.landscape, x: Number.NaN }, portrait: validCrop.portrait },
    { landscape: { ...validCrop.landscape, zoom: 1 }, portrait: validCrop.portrait },
    { landscape: { x: '0', y: 0, width: 1, height: 1 }, portrait: validCrop.portrait },
  ]) {
    assert.equal(isValidDualAspectBannerCrop(invalid), false);
  }
});

test('normalizeEventOfficialUrl validates strict http(s) URLs matching Postgres CHECK', () => {
  assert.equal(normalizeEventOfficialUrl('  https://comiket.co.jp/  '), 'https://comiket.co.jp/');
  assert.equal(normalizeEventOfficialUrl('http://example.com/path?a=1#top'), 'http://example.com/path?a=1#top');
  assert.equal(normalizeEventOfficialUrl('https://example.com:65535/ok'), 'https://example.com:65535/ok');
  assert.equal(normalizeEventOfficialUrl('http://203.0.113.10:8080/event'), 'http://203.0.113.10:8080/event');
  assert.equal(normalizeEventOfficialUrl('https://xn--r8jz45g.jp/'), 'https://xn--r8jz45g.jp/');
  assert.equal(isValidEventOfficialUrl('https://x.com/comiket_air'), true);
  assert.equal(isValidEventOfficialUrl('  https://x.com/comiket_air  '), false);

  for (const bad of [
    '',
    '   ',
    'javascript:alert(1)',
    'data:text/html,hi',
    'ftp://example.com/a',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://example.com/with space',
    'https://example.com/line\nbreak',
    'https://example.com/back\\slash',
    'https://localhost/event',
    'https://.example.com/',
    'https://example..com/',
    'https://a',
    'https://example.com:0/',
    'https://example.com:080/',
    'https://example.com:65536/',
    'https://example.com:70000/',
    'https://example.com:abc/',
    'https://example.com:80:80/',
    'https://999.999.999.999/',
    'https://-bad.example.com/',
    'https://bad-.example.com/',
    `https://example.com/${'a'.repeat(EVENT_OFFICIAL_URL_MAX_LENGTH)}`,
  ]) {
    assert.equal(normalizeEventOfficialUrl(bad), null, `expected invalid: ${bad}`);
    assert.equal(isValidEventOfficialUrl(bad), false, `expected invalid: ${bad}`);
  }
});

function createMockClient() {
  const session = { user: { id: user, is_anonymous: false }, access_token: 'test-token' };
  const calls: { kind: string; name?: string; args?: Record<string, unknown> }[] = [];
  const hooks = {
    rpc(_name: string, _args: Record<string, unknown>): { data: unknown; error: { code: string } | null; status: number } {
      return { data: null, error: null, status: 200 };
    },
    upload(_path: string, _file: File) {},
  };
  const client = {
    auth: { getSession: () => ({ data: { session }, error: null }) },
    functionsUrl: 'https://example.test/functions/v1',
    functions: {
      invoke(name: string, req: { body: Record<string, unknown> }) {
        calls.push({ kind: 'function', name, args: req.body });
        return { data: { mode: 'supabase_fallback' }, error: null };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      return {
        setHeader() {
          calls.push({ kind: 'rpc', name, args });
          const reply = hooks.rpc(name, args);
          return { ...reply, abortSignal: () => reply };
        },
      };
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, EVENT_BANNER_BUCKET);
        return {
          setHeader() {
            return {
              upload(p: string, f: File) {
                calls.push({ kind: 'upload', name: p });
                hooks.upload(p, f);
                return { error: null };
              },
            };
          },
        };
      },
    },
  } as unknown as SupabaseClient;
  return { client, hooks, calls, session };
}

test('setEventOfficialUrl validates input, saves/clears via RPC, and maps errors', async () => {
  const { client, hooks, calls } = createMockClient();
  await assert.rejects(setEventOfficialUrl(client, user, team, event, 'javascript:alert(1)'), /官方网址/);
  assert.equal(calls.length, 0);

  hooks.rpc = (name, args) => {
    assert.equal(name, 'set_event_official_url');
    assert.deepEqual(args, { p_team_id: team, p_event_id: event, p_official_url: 'https://comiket.co.jp/' });
    return { data: { teamId: team, eventId: event, officialUrl: 'https://comiket.co.jp/' }, error: null, status: 200 };
  };
  assert.deepEqual(
    await setEventOfficialUrl(client, user, team, event, '  https://comiket.co.jp/  '),
    { teamId: team, eventId: event, officialUrl: 'https://comiket.co.jp/' },
  );

  hooks.rpc = (_name, args) => {
    assert.equal(args.p_official_url, null);
    return { data: { teamId: team, eventId: event, officialUrl: null }, error: null, status: 200 };
  };
  assert.deepEqual(await setEventOfficialUrl(client, user, team, event, '   '), { teamId: team, eventId: event, officialUrl: null });

  hooks.rpc = () => ({ data: null, error: { code: '42501' }, status: 403 });
  await assert.rejects(setEventOfficialUrl(client, user, team, event, 'https://comiket.co.jp/'), /权限/);
});

test('setEventBannerWithCrop and uploadAndSaveDualAspectEventBanner validate scope, path, crop and response', async () => {
  const { client, hooks, calls } = createMockClient();
  await assert.rejects(setEventBannerWithCrop(client, user, team, event, null, validCrop), /缺少横幅图片/);
  await assert.rejects(
    setEventBannerWithCrop(client, user, team, event, bannerPath, { ...validCrop, landscape: { x: 0.8, y: 0, width: 0.5, height: 0.5 } }),
    /裁切参数无效/,
  );
  assert.equal(calls.length, 0);

  hooks.rpc = (name, args) => {
    if (name === 'discard_unattached_event_banner') {
      return { data: { discarded: true }, error: null, status: 200 };
    }
    assert.equal(name, 'set_event_banner_with_crop');
    // Simulate PostgreSQL jsonb key ordering: "portrait" (len 8) precedes "landscape" (len 9),
    // and rect keys sort as x, y, width, height.
    const crop = args.p_banner_crop as DualAspectBannerCrop | null;
    const pgOrderedCrop = crop
      ? {
          portrait: { x: crop.portrait.x, y: crop.portrait.y, width: crop.portrait.width, height: crop.portrait.height },
          landscape: { x: crop.landscape.x, y: crop.landscape.y, width: crop.landscape.width, height: crop.landscape.height },
        }
      : null;
    return {
      data: {
        teamId: team,
        eventId: event,
        bannerPath: args.p_banner_path,
        bannerMediaId: args.p_banner_path ? media : null,
        bannerCrop: pgOrderedCrop,
      },
      error: null,
      status: 200,
    };
  };

  const recrop = await setEventBannerWithCrop(client, user, team, event, bannerPath, validCrop, undefined, { recropOnly: true });
  assert.deepEqual(recrop, { teamId: team, eventId: event, bannerPath, bannerMediaId: media, bannerCrop: validCrop });
  assert.equal(dualAspectBannerCropsEqual(recrop.bannerCrop, validCrop), true);
  assert.equal(calls.at(-1)?.args?.p_recrop_only, true);

  const file = new File(['master-bytes'], 'poster.webp', { type: 'image/webp' });
  const uploaded = await uploadAndSaveDualAspectEventBanner(client, user, team, event, file, validCrop);
  assert.equal(uploaded.teamId, team);
  assert.equal(uploaded.eventId, event);
  assert.deepEqual(uploaded.bannerCrop, validCrop);
  assert.ok(uploaded.bannerPath.startsWith(`${team}/${event}/`));

  // Stale recrop PT409 maps cleanly
  hooks.rpc = () => ({ data: null, error: { code: 'PT409' }, status: 409 });
  await assert.rejects(
    setEventBannerWithCrop(client, user, team, event, bannerPath, validCrop, undefined, { recropOnly: true }),
    /更换或移除/,
  );

  // Definitive attach rejection after upload triggers authorized unattached banner discard cleanup
  calls.length = 0;
  hooks.rpc = (name) => {
    if (name === 'set_event_banner_with_crop') return { data: null, error: { code: '22023' }, status: 400 };
    if (name === 'discard_unattached_event_banner') return { data: { discarded: true }, error: null, status: 200 };
    return { data: null, error: null, status: 200 };
  };
  await assert.rejects(uploadAndSaveDualAspectEventBanner(client, user, team, event, file, validCrop), /裁切参数无效/);
  assert.ok(calls.some(call => call.kind === 'rpc' && call.name === 'discard_unattached_event_banner'));
});

test('renderBannerMasterFile preserves aspect ratio and caps long edge to 2400px', async (t: TestContext) => {
  const sizes: [number, number][] = [];
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    fillStyle: '',
    fillRect() {},
    drawImage() {},
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    toBlob(done: (blob: Blob | null) => void, type: string) {
      sizes.push([this.width, this.height]);
      done(new Blob(['ok'], { type }));
    },
  };
  class MockImage {
    naturalWidth = 4800;
    naturalHeight = 3600;
    onload?: () => void;
    set src(_v: string) { queueMicrotask(() => this.onload?.()); }
  }
  for (const [name, value] of Object.entries({
    Image: MockImage,
    document: { createElement: () => canvas },
  })) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, name, prev);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const rendered = await renderBannerMasterFile({ width: 4800, height: 3600, url: 'blob:master', release() {} });
  assert.equal(rendered.type, 'image/webp');
  assert.ok(rendered.size <= EVENT_BANNER_MASTER_MAX_BYTES);
  assert.deepEqual(sizes, [[2400, 1800]]);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});

test('directory and access space parsers validate and forward Stage 1 fields while staying backward compatible', async () => {
  const { client, hooks } = createMockClient();
  const baseTeamEntry = {
    id: event, name: 'Comiket 109', status: 'prepared', startsAt: null, canEnter: true, canManage: true,
    days: ['2099-08-10', '2099-08-11'], membershipMode: 'selected',
    bannerPath, bannerCrop: validCrop, officialUrl: 'https://comiket.co.jp/', taskCount: 12,
  };
  const parsedDir = parseTeamActivityDirectory({
    teamId: team, teamName: 'Team A', teamRole: 'owner', canManage: true, events: [baseTeamEntry],
  }, team);
  assert.deepEqual(parsedDir.events[0].bannerCrop, validCrop);
  assert.equal(parsedDir.events[0].officialUrl, 'https://comiket.co.jp/');
  assert.equal(parsedDir.events[0].taskCount, 12);

  // Reject crop without bannerPath and non-string officialUrl; safely suppress malformed optional URL strings on read
  assert.throws(() => parseTeamActivityDirectory({
    teamId: team, teamName: 'Team A', teamRole: 'owner', canManage: true,
    events: [{ ...baseTeamEntry, bannerPath: null, bannerCrop: validCrop }],
  }, team), /无法核对/);
  assert.throws(() => parseTeamActivityDirectory({
    teamId: team, teamName: 'Team A', teamRole: 'owner', canManage: true,
    events: [{ ...baseTeamEntry, officialUrl: 12345 }],
  }, team), /无法核对/);
  const suppressedDir = parseTeamActivityDirectory({
    teamId: team, teamName: 'Team A', teamRole: 'owner', canManage: true,
    events: [{ ...baseTeamEntry, officialUrl: 'javascript:alert(1)' }],
  }, team);
  assert.equal(suppressedDir.events[0].officialUrl, null);

  hooks.rpc = () => ({
    data: {
      teams: [{ id: team, name: 'Team A', role: 'owner', isMine: true, canManage: true, membershipKind: 'member' }],
      events: [{
        id: event, teamId: team, name: 'Comiket 109', teamName: 'Team A', teamRole: 'owner', role: 'lead',
        status: 'prepared', startsAt: null, isMine: true, canManage: true, isGuest: false,
        membershipKind: 'member', privacy: 'low', canViewMemberProfiles: true,
        bannerPath, bannerCrop: validCrop, officialUrl: 'https://comiket.co.jp/',
        joinedAt: '2026-04-15T12:00:00Z', days: ['2099-08-11', '2099-08-10'],
        venueNames: ['Tokyo Big Sight'], hallCount: 2, taskCount: 12,
      }],
    },
    error: null,
    status: 200,
  });
  const spaces = await loadMyAccessSpaces(client, user);
  assert.deepEqual(spaces.events[0].bannerCrop, validCrop);
  assert.equal(spaces.events[0].officialUrl, 'https://comiket.co.jp/');
  assert.equal(spaces.events[0].joinedAt, '2026-04-15T12:00:00Z');
  assert.deepEqual(spaces.events[0].days, ['2099-08-10', '2099-08-11']);
  assert.deepEqual(spaces.events[0].venueNames, ['Tokyo Big Sight']);
  assert.equal(spaces.events[0].hallCount, 2);
  assert.equal(spaces.events[0].taskCount, 12);

  const ws = workspaceFromAccessSpaces(spaces);
  assert.deepEqual(ws.events[0].bannerCrop, validCrop);
  assert.equal(ws.events[0].officialUrl, 'https://comiket.co.jp/');
  assert.equal(ws.events[0].joinedAt, '2026-04-15T12:00:00Z');
  assert.deepEqual(ws.events[0].days, ['2099-08-10', '2099-08-11']);
  assert.deepEqual(ws.events[0].venueNames, ['Tokyo Big Sight']);
  assert.equal(ws.events[0].hallCount, 2);
  assert.equal(ws.events[0].taskCount, 12);
});

test('activity create wizard validates optional officialUrl and tracks draft dirtiness', () => {
  const base = {
    eventName: 'M3 Autumn 2026',
    officialUrl: '',
    initialStatus: 'draft' as const,
    bannerFile: null,
    dates: ['2099-10-25'],
    hours: [],
    locations: emptyActivityLocations(),
    priorityMode: 'three_tier' as const,
    portalDefaults: defaultActivityInitialPortalDefaults(),
    passphrase: '',
    memberIds: [],
    rosterLoaded: true,
    pendingEvent: null,
  };
  assert.equal(hasActivityCreateDraft({ ...base, eventName: '', dates: [''], officialUrl: 'https://m3net.jp/' }), true);
  assert.equal(evaluateActivityCreateWizard({ ...base, officialUrl: 'https://m3net.jp/' }).stepStatuses.basics, 'complete');
  const bad = evaluateActivityCreateWizard({ ...base, officialUrl: 'javascript:alert(1)' });
  assert.equal(bad.stepStatuses.basics, 'error');
  assert.ok(bad.stepIssues.basics.some(msg => msg.includes('官方网址')));
});

test('UI wiring preserves lazy dual-crop code split, valid HTML card nesting, and officialUrl sanitization', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

  const bannerDialogSrc = read('src/components/EventBannerCropDialog.tsx');
  assert.match(bannerDialogSrc, /const DualAspectBannerCropDialog = lazy\(\(\) => import\('\.\/directory\/DualAspectBannerCropDialog\.tsx'\)\)/);
  assert.match(bannerDialogSrc, /data-projected=\{projectedStyle \? '' : undefined\}/);
  assert.match(bannerDialogSrc, /bannerKey=\{bannerPath \?\? eventId\}/);

  const dualDialogSrc = read('src/components/directory/DualAspectBannerCropDialog.tsx');
  assert.match(dualDialogSrc, /scrollable/);
  assert.match(dualDialogSrc, /DialogScrollBody/);
  assert.match(dualDialogSrc, /DialogStickyFooter/);
  assert.match(dualDialogSrc, /sessionKey = source \? `new:\$\{source\.url\}` : `recrop:\$\{bannerKey \?\? 'existing'\}`/);
  assert.match(dualDialogSrc, /loadState === 'error'/);

  const directorySrc = read('src/components/WorkspaceDirectory.tsx');
  const cardSrc = read('src/components/directory/DirectoryEventCard.tsx');
  assert.match(directorySrc, /normalizeEventOfficialUrl\(/);
  assert.match(cardSrc, /normalizeEventOfficialUrl\(/);
  assert.match(cardSrc, /rel="noopener noreferrer"/);
  assert.match(cardSrc, /dir-card-hit/);
  assert.match(cardSrc, /ratio=\{(?:isList|viewMode === 'list') \? 'portrait' : 'wide'\}/);
  assert.doesNotMatch(cardSrc, /<button[^>]*className="dir-(?:card|row)"[^>]*>[\s\S]*?officialUrl/);

  const envSrc = read('src/components/EnvironmentPage.tsx');
  assert.match(envSrc, /officialUrl=\{pendingEvent\?\.input\.officialUrl \?\? eventOfficialUrl\}/);
  assert.match(envSrc, /bannerCrop=\{newEventBannerCrop\}/);
  assert.match(envSrc, /selectedEvent\.bannerCrop !== undefined/);
  assert.match(envSrc, /selectedEvent\.officialUrl !== undefined/);

  const landscapeCss = cropToCssImageTransform(validCrop.landscape);
  assert.equal(landscapeCss.widthPct, '100%');
  assert.equal(landscapeCss.leftPct, '0%');
  assert.ok(Math.abs(parseFloat(landscapeCss.heightPct) - (100 / 0.75)) < 0.01);
  assert.ok(Math.abs(parseFloat(landscapeCss.topPct) - (-0.125 / 0.75 * 100)) < 0.01);

  const portraitCss = cropToCssImageTransform(validCrop.portrait);
  assert.equal(portraitCss.widthPct, '200%');
  assert.equal(portraitCss.leftPct, '-50%');
  assert.equal(portraitCss.heightPct, '100%');
  assert.equal(portraitCss.topPct, '0%');
});
