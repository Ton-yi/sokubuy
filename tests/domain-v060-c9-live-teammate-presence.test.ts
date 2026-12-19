import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  defaultFieldMapPreferences,
  parseFieldMapPreferences,
} from '../src/lib/field-map-preferences.ts';
import {
  defaultFieldPreferences,
  parseFieldPreferences,
} from '../src/lib/field-preferences.ts';
import {
  FIELD_SETTINGS_SUBPAGES,
  FIELD_SETTINGS_SUBPAGE_TITLES,
  summarizeTeammatePresence,
} from '../src/lib/field-settings-presets.ts';
import {
  PRESENCE_CLOSE_ZOOM_OPACITY,
  PRESENCE_CLOSE_ZOOM_THRESHOLD,
  PRESENCE_DEFAULT_DECAY_SECONDS,
  PRESENCE_DEFAULT_MIN_OPACITY,
  PRESENCE_INITIAL_OPACITY,
  resolvePresenceOpacity,
} from '../src/lib/field-teammate-presence.ts';
import {
  deriveLiveTeammatePresence,
  formatLivePresenceAge,
  hasActivePresenceDecay,
  resolveFieldPresenceZoom,
  teammateAvatarHue,
  teammateAvatarInitial,
  type LiveTeammateMapEntry,
  type LiveTeammateMarker,
} from '../src/lib/field-live-presence.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;
const near = (actual: number, expected: number, label: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: expected ${expected}, got ${actual}`);

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [
      {
        name: 'open-field-map-nav-for-ssr',
        transform(code, id) {
          if (id.endsWith('/FieldMapNavMenu.tsx')) {
            return code.replace('const [open, setOpen] = useState(false);', 'const [open, setOpen] = useState(true);');
          }
          return null;
        },
      },
    ],
  });
});

after(async () => {
  await server.close();
});

/* ============================================================================
 * 1. Persisted preferences (50s / 20% / step-5 snapping / backward compatibility)
 * ============================================================================ */

test('FieldMapPreferences persists teammatePresence with finalized 50s/20%/standard/none defaults and safe snapping', () => {
  const defaults = defaultFieldMapPreferences();
  assert.deepEqual(defaults.teammatePresence, {
    enabled: true,
    decaySeconds: PRESENCE_DEFAULT_DECAY_SECONDS,
    minOpacityPercent: Math.round(PRESENCE_DEFAULT_MIN_OPACITY * 100),
    size: 'standard',
    outline: 'none',
  });
  assert.equal(defaults.teammatePresence.decaySeconds, 50);
  assert.equal(defaults.teammatePresence.minOpacityPercent, 20);

  // Legacy saved profiles without teammatePresence seamlessly inherit defaults.
  assert.deepEqual(parseFieldMapPreferences({}).teammatePresence, defaults.teammatePresence);
  assert.deepEqual(parseFieldPreferences({}).map.teammatePresence, defaults.teammatePresence);

  // Valid custom values round-trip verbatim.
  const custom = parseFieldMapPreferences({
    teammatePresence: { enabled: false, decaySeconds: 95, minOpacityPercent: 35, size: 'compact', outline: 'moss' },
  });
  assert.deepEqual(custom.teammatePresence, {
    enabled: false,
    decaySeconds: 95,
    minOpacityPercent: 35,
    size: 'compact',
    outline: 'moss',
  });
  assert.deepEqual(parseFieldMapPreferences(JSON.parse(JSON.stringify(custom))).teammatePresence, custom.teammatePresence);

  // Clamping, step-5 snapping, and invalid fallback guards.
  assert.equal(parseFieldMapPreferences({ teammatePresence: { decaySeconds: 3 } }).teammatePresence.decaySeconds, 15);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { decaySeconds: 999 } }).teammatePresence.decaySeconds, 180);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { decaySeconds: 48 } }).teammatePresence.decaySeconds, 50);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { decaySeconds: Number.NaN } }).teammatePresence.decaySeconds, 50);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { minOpacityPercent: -10 } }).teammatePresence.minOpacityPercent, 0);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { minOpacityPercent: 90 } }).teammatePresence.minOpacityPercent, 50);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { minOpacityPercent: 18 } }).teammatePresence.minOpacityPercent, 20);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { minOpacityPercent: Number.NaN } }).teammatePresence.minOpacityPercent, 20);
  assert.equal(parseFieldMapPreferences({ teammatePresence: { size: 'huge', outline: 'neon' } }).teammatePresence.size, 'standard');
  assert.equal(parseFieldMapPreferences({ teammatePresence: { size: 'huge', outline: 'neon' } }).teammatePresence.outline, 'none');

  // Settings subpage registry and summary.
  assert.ok(FIELD_SETTINGS_SUBPAGES.includes('teammate-presence'));
  assert.equal(FIELD_SETTINGS_SUBPAGE_TITLES['teammate-presence'], '队友位置图标');
  assert.match(summarizeTeammatePresence(defaults.teammatePresence), /50 秒.*20%.*标准.*无外框/);
  assert.equal(summarizeTeammatePresence({ ...defaults.teammatePresence, enabled: false }), '已关闭');
  assert.match(summarizeTeammatePresence({ ...defaults.teammatePresence, size: 'compact', outline: 'moss' }), /紧凑.*苔绿/);
});

/* ============================================================================
 * 2. Live presence derivation (multi-signal latest sighting, viewer exclusion, zoom)
 * ============================================================================ */

test('deriveLiveTeammatePresence merges purchases, booth marks, location marks, and hall presence (latest wins, self excluded)', () => {
  const now = Date.parse('2026-12-30T02:00:00.000Z');
  const isoAgo = (sec: number) => new Date(now - sec * 1000).toISOString();

  const maps = [
    { id: 'map-east-456', event_day: '2026-12-30', hall: { id: 'hall-e456', name: '东 4-6 馆' } },
    { id: 'map-east-123', event_day: '2026-12-30', hall: { id: 'hall-e123', name: '东 1-3 馆' } },
    { id: 'map-day2', event_day: '2026-12-31', hall: { id: 'hall-e456', name: '东 4-6 馆' } },
  ];
  const activeUnits = [
    { id: 'b-a01', code: 'A-01a', hitArea: { x: 0.1, y: 0.2, width: 0.04, height: 0.03 } },
    { id: 'b-b02', code: 'B-02b', hitArea: { x: 0.3, y: 0.4, width: 0.04, height: 0.03 } },
  ];

  // Empty inputs never fabricate markers.
  const empty = deriveLiveTeammatePresence({
    currentUserId: 'me',
    selectedDay: '2026-12-30',
    activeMapId: 'map-east-456',
    activeMapUnits: activeUnits,
    dayMaps: maps.slice(0, 2),
    rows: [],
    states: new Map(),
    boothMarks: [],
    locationMarks: [],
    hallMarks: [],
    members: [],
    avatarUrls: new Map(),
  });
  assert.equal(empty.activeMapMarkers.length, 0);
  assert.equal(empty.byMapId.size, 0);

  const result = deriveLiveTeammatePresence({
    currentUserId: 'me',
    selectedDay: '2026-12-30',
    activeMapId: 'map-east-456',
    activeMapUnits: activeUnits,
    dayMaps: maps.slice(0, 2),
    rows: [
      // Self recorded a purchase — MUST be excluded.
      { taskId: 't-self', eventMapId: 'map-east-456', eventBoothId: 'b-a01', boothCode: 'A-01a', eventDay: '2026-12-30', boothIsMapped: true },
      // u1 bought at A-01a 15s ago.
      { taskId: 't-u1', eventMapId: 'map-east-456', eventBoothId: 'b-a01', boothCode: 'A-01a', eventDay: '2026-12-30', boothIsMapped: true },
      // u2 bought at B-02b 120s ago on map-east-456, but later moved to map-east-123 via hall presence 10s ago.
      { taskId: 't-u2-old', eventMapId: 'map-east-456', eventBoothId: 'b-b02', boothCode: 'B-02b', eventDay: '2026-12-30', boothIsMapped: true },
      // Day 2 purchase must be ignored while viewing Day 1.
      { taskId: 't-day2', eventMapId: 'map-day2', eventBoothId: 'b-a01', boothCode: 'A-01a', eventDay: '2026-12-31', boothIsMapped: true },
    ],
    states: new Map([
      ['t-self', { purchase: { recordedBy: 'me', recordedAt: isoAgo(2) } }],
      ['t-u1', { purchase: { recordedBy: 'u1', recordedAt: isoAgo(15) } }],
      ['t-u2-old', { purchase: { recordedBy: 'u2', recordedAt: isoAgo(120) } }],
      ['t-day2', { purchase: { recordedBy: 'u4', recordedAt: isoAgo(5) } }],
    ]),
    boothMarks: [
      // u3 marked A-01a 5s ago (shares booth with u1 -> overlap!).
      { boothId: 'b-a01', userId: 'u3', markedAt: isoAgo(5) },
      { boothId: 'b-a01', userId: 'me', markedAt: isoAgo(1) },
    ],
    locationMarks: [
      // u1 also had an older location mark 60s ago at B-02b -> purchase at A-01a (15s ago) must win.
      { actorId: 'u1', actorName: 'みお', mapId: 'map-east-456', boothId: 'b-b02', boothNumber: 'B-02b', createdAt: isoAgo(60), eventDay: '2026-12-30' },
    ],
    hallMarks: [
      // u2 moved to hall-e123 10s ago -> overrides u2's 120s-ago purchase on map-east-456.
      { userId: 'u2', displayName: 'ハル', hallId: 'hall-e123', markedAt: isoAgo(10) },
      { userId: 'me', displayName: '我', hallId: 'hall-e123', markedAt: isoAgo(1) },
    ],
    members: [
      { id: 'u1', name: 'みお' },
      { id: 'u3', name: 'Ken' },
    ],
    avatarUrls: new Map([['u1', 'blob:avatar-u1']]),
  });

  // Self and day-2 user must never appear.
  const allUserIds = [...result.byMapId.values()].flat().map(item => item.userId);
  assert.equal(allUserIds.includes('me'), false, 'viewer must never appear as a teammate');
  assert.equal(allUserIds.includes('u4'), false, 'other-day activity must not leak into current day');

  // Active map (map-east-456): u3 (5s) and u1 (15s) share A-01a; u2 moved away to map-east-123!
  assert.deepEqual(
    result.activeMapMarkers.map(m => ({ id: m.userId, booth: m.boothCode, avatar: m.avatarUrl })),
    [
      { id: 'u3', booth: 'A-01a', avatar: undefined },
      { id: 'u1', booth: 'A-01a', avatar: 'blob:avatar-u1' },
    ],
  );
  // Center anchor of A-01a: (0.1 + 0.04/2, 0.2 + 0.03/2) = (0.12, 0.215)
  near(result.activeMapMarkers[0].anchorX, 0.12, 'A-01a anchorX');
  near(result.activeMapMarkers[0].anchorY, 0.215, 'A-01a anchorY');

  // Map-list stacks: map-east-456 has [u3, u1] freshest-first; map-east-123 has [u2].
  assert.deepEqual(result.byMapId.get('map-east-456')?.map(m => m.userId), ['u3', 'u1']);
  assert.deepEqual(result.byMapId.get('map-east-123')?.map(m => ({ id: m.userId, booth: m.boothCode })), [{ id: 'u2', booth: null }]);

  // Battery-friendly active-decay detection and formatting helpers.
  assert.equal(hasActivePresenceDecay(result.activeMapMarkers, now, 50), true);
  assert.equal(hasActivePresenceDecay(result.activeMapMarkers, now + 120_000, 50), false);
  assert.equal(hasActivePresenceDecay([], now, 50), false);
  assert.match(formatLivePresenceAge(0), /刚刚|0 秒前/);
  assert.equal(formatLivePresenceAge(12), '12 秒前');
  assert.equal(formatLivePresenceAge(125), '2 分钟前');
  assert.equal(teammateAvatarInitial('  みお  '), 'み');
  assert.equal(teammateAvatarInitial('Ken'), 'K');
  assert.ok(teammateAvatarHue('u1') >= 0 && teammateAvatarHue('u1') < 360);
});

test('resolveFieldPresenceZoom maps overview to ~1.0 (80% fresh) and booth-readable scale to >= 1.8 (10% cap) across small & huge halls', () => {
  const viewport = { width: 390, height: 700 };
  const canvas = { width: 1000, height: 1000 };
  const fitScale = 0.39;

  // 1) Normal hall (~100 booths, each ~0.04x0.03)
  const normalBooth = { width: 0.04, height: 0.03 };
  const normalOverview = resolveFieldPresenceZoom(fitScale, viewport, canvas, normalBooth);
  near(resolvePresenceOpacity({ elapsedSeconds: 0, decaySeconds: 50, minOpacity: 0.2, zoom: normalOverview }), PRESENCE_INITIAL_OPACITY, 'normal overview stays 80%');
  // At booth-readable scale (~1.1x scale -> booth ~38px), zoom reaches >= 1.8 -> 10% cap
  const normalClose = resolveFieldPresenceZoom(1.2, viewport, canvas, normalBooth);
  assert.ok(normalClose >= PRESENCE_CLOSE_ZOOM_THRESHOLD, `normal close zoom (${normalClose}) should reach >= ${PRESENCE_CLOSE_ZOOM_THRESHOLD}`);
  near(resolvePresenceOpacity({ elapsedSeconds: 0, decaySeconds: 50, minOpacity: 0.2, zoom: normalClose }), PRESENCE_CLOSE_ZOOM_OPACITY, 'normal close caps to 10%');

  // 2) Giant Comiket hall (~10,000 booths, each ~0.008x0.006): mid-zoom stays visible, readable scale caps to 10%
  const comiketBooth = { width: 0.008, height: 0.006 };
  const comiketOverview = resolveFieldPresenceZoom(fitScale, viewport, canvas, comiketBooth);
  near(resolvePresenceOpacity({ elapsedSeconds: 0, decaySeconds: 50, minOpacity: 0.2, zoom: comiketOverview }), PRESENCE_INITIAL_OPACITY, 'Comiket overview stays 80%');
  const comiketReadable = resolveFieldPresenceZoom(5.5, viewport, canvas, comiketBooth);
  assert.ok(comiketReadable >= PRESENCE_CLOSE_ZOOM_THRESHOLD, `Comiket readable zoom (${comiketReadable}) should reach >= ${PRESENCE_CLOSE_ZOOM_THRESHOLD}`);
  near(resolvePresenceOpacity({ elapsedSeconds: 0, decaySeconds: 50, minOpacity: 0.2, zoom: comiketReadable }), PRESENCE_CLOSE_ZOOM_OPACITY, 'Comiket close caps to 10%');

  // 3) Invalid / unmeasured viewport never produces NaN
  assert.equal(resolveFieldPresenceZoom(1, { width: 0, height: 0 }, canvas, normalBooth), 1);
  assert.equal(resolveFieldPresenceZoom(Number.NaN, viewport, canvas, normalBooth), 1);
});

/* ============================================================================
 * 3. Production UI SSR: FieldMapTeammateOverlay, FieldMapNavMenu, FieldSettingsPanel
 * ============================================================================ */

test('FieldMapTeammateOverlay renders Scheme C avatar markers (img + initial fallback), respects 10% close-zoom cap and pointer-events:none', async () => {
  const { default: FieldMapTeammateOverlay } = await server.ssrLoadModule('/src/components/FieldMapTeammateOverlay.tsx') as
    typeof import('../src/components/FieldMapTeammateOverlay.tsx');
  const now = Date.parse('2026-12-30T02:00:00.000Z');
  const prefs = defaultFieldMapPreferences().teammatePresence;
  const markers: LiveTeammateMarker[] = [
    { userId: 'u1', displayName: 'みお', initial: 'み', hue: 18, avatarUrl: 'https://example.test/mio.png', mapId: 'm1', boothId: 'b1', boothCode: 'A-01a', anchorX: 0.25, anchorY: 0.5, atMs: now },
    { userId: 'u2', displayName: 'Ken', initial: 'K', hue: 200, mapId: 'm1', boothId: 'b1', boothCode: 'A-01a', anchorX: 0.25, anchorY: 0.5, atMs: now - 10_000 },
  ];

  // Disabled or empty renders nothing.
  assert.equal(renderToStaticMarkup(createElement(FieldMapTeammateOverlay, {
    markers, preferences: { ...prefs, enabled: false }, effectiveZoom: 1, nowMs: now,
  })), '');
  assert.equal(renderToStaticMarkup(createElement(FieldMapTeammateOverlay, {
    markers: [], preferences: prefs, effectiveZoom: 1, nowMs: now,
  })), '');

  // Overview zoom: fresh marker at 0.8 opacity, real avatar <img> rendered, initial fallback rendered, same-booth overlap marked.
  const overviewHtml = renderToStaticMarkup(createElement(FieldMapTeammateOverlay, {
    markers, preferences: prefs, effectiveZoom: 1, nowMs: now,
  }));
  assert.match(overviewHtml, /data-field-presence-layer=""/);
  assert.match(overviewHtml, /src="https:\/\/example\.test\/mio\.png"/);
  assert.match(overviewHtml, />K</);
  assert.match(overviewHtml, /opacity:0\.8\b/);
  assert.match(overviewHtml, /data-presence-overlap="2"/);

  // Close zoom: markers forced down to 10% (opacity:0.1).
  const closeHtml = renderToStaticMarkup(createElement(FieldMapTeammateOverlay, {
    markers, preferences: prefs, effectiveZoom: 2.2, nowMs: now,
  }));
  assert.match(closeHtml, /opacity:0\.1\b/);
  assert.doesNotMatch(closeHtml, /opacity:0\.8\b/);

  const overlayCss = readSource('src/components/field-teammate-presence.css');
  assert.match(overlayCss, /pointer-events:\s*none/, 'overlay must never intercept map booth clicks or pans');
});

test('FieldMapNavMenu renders inline right-side +N teammate avatar stack and preserves backward compatibility when omitted', async () => {
  const { default: FieldMapNavMenu } = await server.ssrLoadModule('/src/components/FieldMapNavMenu.tsx') as
    typeof import('../src/components/FieldMapNavMenu.tsx');
  const now = Date.parse('2026-12-30T02:00:00.000Z');
  const maps = [
    { id: 'm1', name: '东 4-6 馆', event_day: '2026-12-30', hall: { id: 'h1', name: '东 4-6 馆' } },
    { id: 'm2', name: '企业摊位', event_day: '2026-12-30', hall: { id: 'h2', name: '企业摊' } },
  ] as never[];

  const sixMembers: LiveTeammateMapEntry[] = Array.from({ length: 6 }, (_, i) => ({
    userId: `u${i + 1}`,
    displayName: `队员${i + 1}`,
    initial: String(i + 1),
    hue: (i * 55) % 360,
    mapId: 'm1',
    boothCode: `A-0${i + 1}a`,
    atMs: now - i * 8_000,
  }));
  const mapTeammates = new Map<string, readonly LiveTeammateMapEntry[]>([['m1', sixMembers]]);

  const html = renderToStaticMarkup(createElement(FieldMapNavMenu, {
    maps,
    selectedMapId: 'm1',
    selectedDay: '2026-12-30',
    eventDays: ['2026-12-30'],
    mapTeammates,
    nowMs: now,
    onMapChange() {},
    children: () => null,
  }));
  assert.match(html, /data-map-teammates="m1"/);
  assert.match(html, /data-presence-overflow="3"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*data-presence-overflow="3"/);
  assert.match(html, /\+3/);
  assert.match(html, /A-01a/, 'expandable teammate list includes latest booth');
  assert.doesNotMatch(html, /data-map-teammates="m2"/, 'maps with zero teammates stay compact without empty stack chrome');
});

test('FieldSettingsPanel exposes the teammate-presence subpage with step-5 steppers and a scroll-following sticky preview', async () => {
  const { default: FieldSettingsPanel } = await server.ssrLoadModule('/src/components/FieldSettingsPanel.tsx') as
    typeof import('../src/components/FieldSettingsPanel.tsx');
  const baseProps = {
    preferences: defaultFieldPreferences(),
    onChange() {},
    routeArrowStyle: defaultFieldRouteArrowStyle,
    onRouteArrowStyleChange() {},
    client: null as never,
    userId: '00000000-0000-4000-8000-000000000001',
    teamId: '00000000-0000-4000-8000-000000000002',
    eventId: '00000000-0000-4000-8000-000000000003',
    markCommands: {
      snapshot: { personal: { items: [] }, shared: { items: [] }, canManage: false },
      loading: false,
      saving: false,
      error: '',
      refresh: async () => {},
      savePersonal: async () => true,
      saveShared: async () => true,
    } as never,
    markExitGuardRef: { current: null },
    imagePreload: {
      status: 'idle',
      progress: { total: 0, done: 0, failed: 0 },
      preload: () => {},
      cancel: () => {},
      clear: async () => {},
    } as never,
    online: true,
    onSubpageChange() {},
  };

  // Overview exposes the drill-down row with finalized 50s / 20% summary.
  const overviewHtml = renderToStaticMarkup(createElement(FieldSettingsPanel, { ...baseProps, subpage: null }));
  assert.match(overviewHtml, /队友位置图标/);
  assert.match(overviewHtml, /50 秒.*20%/);

  // Subpage renders scroll-following sticky preview + step-5 steppers + size + outline swatches.
  const subpageHtml = renderToStaticMarkup(createElement(FieldSettingsPanel, { ...baseProps, subpage: 'teammate-presence' }));
  assert.equal(subpageHtml.includes('undefined'), false);
  assert.equal(subpageHtml.includes('NaN'), false);
  assert.match(subpageHtml, /data-field-presence-sticky-preview=""/);
  assert.match(subpageHtml, /data-presence-scheme="c"/);
  assert.match(subpageHtml, /在地图上显示队友位置图标/);
  for (const key of ['decay', 'min-opacity']) {
    assert.match(subpageHtml, new RegExp(`data-presence-stepper="${key}"`));
    assert.match(subpageHtml, new RegExp(`data-presence-step="${key}:dec"`));
    assert.match(subpageHtml, new RegExp(`data-presence-step="${key}:inc"`));
  }
  assert.match(subpageHtml, /50 秒/);
  assert.match(subpageHtml, /20%/);
  assert.match(subpageHtml, /data-presence-size="compact"/);
  assert.match(subpageHtml, /data-presence-size="standard"/);
  assert.match(subpageHtml, /data-presence-outline="none"/);
  assert.match(subpageHtml, /data-presence-action="zoom-toggle"/);
  assert.match(subpageHtml, /data-presence-action="play"/);

  const css = readSource('src/components/field-teammate-presence.css');
  assert.match(css, /position:\s*sticky/, 'settings subpage preview must stick while scrolling');
});

test('production wiring keeps LiveFieldPage < 1200 lines, live-field slices <= 500 lines, and zero ux-lab coupling', () => {
  assert.ok(countLines('src/components/LiveFieldPage.tsx') < 1200, 'LiveFieldPage.tsx must stay below 1,200 lines');
  assert.ok(existsSync(new URL('src/components/live-field/fieldTeammatePresence.tsx', root)));
  assert.ok(countLines('src/components/live-field/fieldTeammatePresence.tsx') <= 500);
  assert.ok(countLines('src/components/FieldMapTeammateOverlay.tsx') <= 350);
  assert.ok(countLines('src/components/FieldSettingsTeammatePresenceSubpage.tsx') <= 400);

  for (const rel of [
    'src/components/LiveFieldPage.tsx',
    'src/components/FieldMapViewport.tsx',
    'src/components/FieldMapTeammateOverlay.tsx',
    'src/components/FieldMapNavMenu.tsx',
    'src/components/FieldSettingsPanel.tsx',
    'src/components/FieldSettingsTeammatePresenceSubpage.tsx',
    'src/components/live-field/fieldTeammatePresence.tsx',
  ]) {
    assert.doesNotMatch(readSource(rel), /ux-lab/, `${rel} must never import anything from ux-lab`);
  }

  // Regression guards for P2 blind-review fixes:
  // 1) Root hook must NOT run a 1 s setInterval (avoids 30k-booth FieldMapCanvas re-renders); leaf overlay owns the clock.
  const hookSrc = readSource('src/components/live-field/fieldTeammatePresence.tsx');
  assert.doesNotMatch(hookSrc, /setInterval/, 'root presence hook must not tick every second');
  assert.match(hookSrc, /seenMarks/, 'hook must retain latest location mark per actor across toast dismissals');
  assert.match(hookSrc, /loadRecentFieldLocationMarks/, 'hook must load authoritative cross-map location marks independent of unread cursor');
  assert.match(hookSrc, /activity\?\.map\.id === mapId/, 'boothMarks must be gated on active map match');
  const overlaySrc = readSource('src/components/FieldMapTeammateOverlay.tsx');
  assert.match(overlaySrc, /hasActivePresenceDecay[\s\S]*?setInterval/, 'leaf overlay owns the battery-friendly 1 s decay clock');
});
