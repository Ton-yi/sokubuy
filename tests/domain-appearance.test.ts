import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  APPEARANCE_CANVAS_THEME_COLORS,
  APPEARANCE_MODES,
  APPEARANCE_SCENES,
  APPEARANCE_STORAGE_KEY,
  APPEARANCE_THEMES,
  applyAppearanceAttributes,
  applyThemeColorMeta,
  buildAppearanceSnapshot,
  DEFAULT_APPEARANCE_PREFERENCES,
  initAppearance,
  LEGACY_FIELD_THEME_COLOR,
  parseAppearancePreferences,
  readStoredAppearance,
  resolveColorMode,
  resolveSceneForHash,
  resolveThemeColor,
  serializeAppearancePreferences,
  writeStoredAppearance,
} from '../src/lib/appearance.ts';
import { cn, mergeBaseClassName } from '../src/ui/cn.ts';

function readRepoFile(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

function runIndexPrepaintScript({
  stored,
  throwOnRead = false,
  throwOnGetter = false,
  prefersDark = false,
  hash = '',
}: {
  stored?: string | null;
  throwOnRead?: boolean;
  throwOnGetter?: boolean;
  prefersDark?: boolean;
  hash?: string;
}) {
  const html = readRepoFile('index.html');
  const scriptMatch = html.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/);
  assert.ok(scriptMatch, 'index.html should contain an inline pre-paint script in <head>');

  const dataset: Record<string, string | undefined> = {};
  const sandboxWindow: Record<string, unknown> = {
    matchMedia(query: string) {
      assert.equal(query, '(prefers-color-scheme: dark)');
      return { matches: prefersDark };
    },
    location: { hash },
  };
  Object.defineProperty(sandboxWindow, 'localStorage', {
    get() {
      if (throwOnGetter) throw new Error('SecurityError');
      return {
        getItem(key: string) {
          assert.equal(key, APPEARANCE_STORAGE_KEY);
          if (throwOnRead) throw new Error('SecurityError');
          return stored ?? null;
        },
      };
    },
  });
  const sandboxDocument = { documentElement: { dataset } };
  vm.runInNewContext(scriptMatch[1], {
    window: sandboxWindow,
    document: sandboxDocument,
  });
  return dataset;
}

function runIndexPrepaintScriptWithMeta({
  stored,
  prefersDark = false,
  hash = '',
}: {
  stored?: string | null;
  prefersDark?: boolean;
  hash?: string;
}) {
  const html = readRepoFile('index.html');
  const scriptMatch = html.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/);
  assert.ok(scriptMatch, 'index.html should contain an inline pre-paint script in <head>');

  const dataset: Record<string, string | undefined> = {};
  let themeColor: string | null = null;
  const sandboxWindow = {
    matchMedia: () => ({ matches: prefersDark }),
    location: { hash },
    localStorage: { getItem: () => stored ?? null },
  };
  const sandboxDocument = {
    documentElement: { dataset },
    querySelector(selector: string) {
      if (selector !== 'meta[name="theme-color"]') return null;
      return {
        setAttribute(name: string, value: string) {
          assert.equal(name, 'content');
          themeColor = value;
        },
      };
    },
  };
  vm.runInNewContext(scriptMatch[1], {
    window: sandboxWindow,
    document: sandboxDocument,
  });
  return { dataset, themeColor };
}

test('appearance storage key is isolated from legacy stallrun keys', () => {
  assert.equal(APPEARANCE_STORAGE_KEY, 'sokubuy.appearance.v1');
  assert.equal(APPEARANCE_STORAGE_KEY.startsWith('stallrun'), false);
});

test('parseAppearancePreferences validates theme and mode and falls back safely', () => {
  assert.deepEqual(parseAppearancePreferences(null), DEFAULT_APPEARANCE_PREFERENCES);
  assert.deepEqual(parseAppearancePreferences(undefined), DEFAULT_APPEARANCE_PREFERENCES);
  assert.deepEqual(parseAppearancePreferences(['pine', 'dark']), DEFAULT_APPEARANCE_PREFERENCES);
  assert.deepEqual(parseAppearancePreferences({ theme: 'unknown', mode: 'auto' }), {
    theme: 'pine',
    mode: 'system',
  });

  for (const theme of APPEARANCE_THEMES) {
    for (const mode of APPEARANCE_MODES) {
      const parsed = parseAppearancePreferences({ theme, mode, extra: 'ignored' });
      assert.deepEqual(parsed, { theme, mode });
      const roundTripped = parseAppearancePreferences(
        JSON.parse(serializeAppearancePreferences(parsed)),
      );
      assert.deepEqual(roundTripped, { theme, mode });
    }
  }
});

test('resolveColorMode handles light, dark, and system preferences', () => {
  assert.equal(resolveColorMode('light', false), 'light');
  assert.equal(resolveColorMode('light', true), 'light');
  assert.equal(resolveColorMode('dark', false), 'dark');
  assert.equal(resolveColorMode('dark', true), 'dark');
  assert.equal(resolveColorMode('system', false), 'light');
  assert.equal(resolveColorMode('system', true), 'dark');
});

test('resolveSceneForHash maps mobile field routes to expressive and workspace routes to crisp', () => {
  for (const fieldHash of [
    '#field',
    '#FIELD',
    '#field/00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002/00000000-0000-0000-0000-000000000003',
    '#field/00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002/00000000-0000-0000-0000-000000000003?view=chat',
    '#fixture',
    '#fixture?demo=1',
  ]) {
    assert.equal(resolveSceneForHash(fieldHash), 'expressive', `expected expressive for ${fieldHash}`);
  }

  for (const workspaceHash of [
    '',
    '#environment',
    '#maps',
    '#map-editor',
    '#team-maps/00000000-0000-0000-0000-000000000001',
    '#task-management/00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002',
    '#overview',
    '#field-settings-other',
  ]) {
    assert.equal(resolveSceneForHash(workspaceHash), 'crisp', `expected crisp for ${workspaceHash}`);
  }
});

test('storage helpers round-trip preferences and tolerate storage errors', () => {
  const memory = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
  };

  assert.deepEqual(readStoredAppearance(mockStorage), DEFAULT_APPEARANCE_PREFERENCES);
  writeStoredAppearance({ theme: 'terracotta', mode: 'dark' }, mockStorage);
  assert.deepEqual(readStoredAppearance(mockStorage), { theme: 'terracotta', mode: 'dark' });

  memory.set(APPEARANCE_STORAGE_KEY, '{not-valid-json');
  assert.deepEqual(readStoredAppearance(mockStorage), DEFAULT_APPEARANCE_PREFERENCES);

  const throwingStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.deepEqual(readStoredAppearance(throwingStorage), DEFAULT_APPEARANCE_PREFERENCES);
  assert.doesNotThrow(() => writeStoredAppearance({ theme: 'sky', mode: 'light' }, throwingStorage));
});

test('initAppearance and storage helpers survive a throwing window.localStorage getter', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const dataset: Record<string, string | undefined> = {};
  const fakeWindow: Record<string, unknown> = {
    location: { hash: '#field' },
    matchMedia: () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener() {},
    removeEventListener() {},
  };
  Object.defineProperty(fakeWindow, 'localStorage', {
    get() {
      throw new Error('SecurityError: localStorage disabled');
    },
  });

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = { documentElement: { dataset } };
  let cleanup: (() => void) | undefined;
  try {
    assert.deepEqual(readStoredAppearance(), DEFAULT_APPEARANCE_PREFERENCES);
    assert.doesNotThrow(() => writeStoredAppearance({ theme: 'sky', mode: 'dark' }));
    assert.doesNotThrow(() => {
      cleanup = initAppearance();
    });
    assert.deepEqual(dataset, {
      uiTheme: 'pine',
      uiMode: 'system',
      uiResolvedMode: 'dark',
      uiScene: 'expressive',
    });
  } finally {
    cleanup?.();
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDocument;
  }
});

test('applyAppearanceAttributes writes all four data-ui-* attributes', () => {
  const target = { dataset: {} as Record<string, string | undefined> };
  const snapshot = buildAppearanceSnapshot({ theme: 'indigo', mode: 'system' }, true, '#field');
  applyAppearanceAttributes(target, snapshot);
  assert.deepEqual(target.dataset, {
    uiTheme: 'indigo',
    uiMode: 'system',
    uiResolvedMode: 'dark',
    uiScene: 'expressive',
  });
});

test('resolveThemeColor and applyThemeColorMeta sync canvas colors for both crisp and expressive scenes', () => {
  for (const theme of APPEARANCE_THEMES) {
    for (const resolvedMode of ['light', 'dark'] as const) {
      const crispSnapshot = buildAppearanceSnapshot({ theme, mode: resolvedMode }, false, '#environment');
      assert.equal(resolveThemeColor(crispSnapshot), APPEARANCE_CANVAS_THEME_COLORS[theme][resolvedMode]);

      let written = '';
      applyThemeColorMeta(
        {
          querySelector(selector: string) {
            assert.equal(selector, 'meta[name="theme-color"]');
            return {
              setAttribute(name: string, value: string) {
                assert.equal(name, 'content');
                written = value;
              },
            };
          },
        },
        crispSnapshot,
      );
      assert.equal(written, APPEARANCE_CANVAS_THEME_COLORS[theme][resolvedMode]);

      const expressiveSnapshot = buildAppearanceSnapshot({ theme, mode: resolvedMode }, false, '#field');
      assert.equal(resolveThemeColor(expressiveSnapshot), APPEARANCE_CANVAS_THEME_COLORS[theme][resolvedMode],
        `expressive scene should also use canvas color for theme=${theme} mode=${resolvedMode}`);
    }
  }

  assert.doesNotThrow(() => applyThemeColorMeta(null, buildAppearanceSnapshot({ theme: 'pine', mode: 'light' }, false, '')));
  assert.doesNotThrow(() => applyThemeColorMeta({}, buildAppearanceSnapshot({ theme: 'pine', mode: 'light' }, false, '')));
});

test('index.html pre-paint script syncs meta[name="theme-color"] identically to resolveThemeColor', () => {
  for (const theme of APPEARANCE_THEMES) {
    for (const mode of APPEARANCE_MODES) {
      for (const prefersDark of [false, true]) {
        for (const hash of ['', '#environment', '#field']) {
          const { themeColor } = runIndexPrepaintScriptWithMeta({
            stored: JSON.stringify({ theme, mode }),
            prefersDark,
            hash,
          });
          const expected = resolveThemeColor(buildAppearanceSnapshot({ theme, mode }, prefersDark, hash));
          assert.equal(themeColor, expected);
        }
      }
    }
  }
});

test('index.html pre-paint script matches buildAppearanceSnapshot across scenarios', () => {
  const cases = [
    { stored: null, prefersDark: false, hash: '' },
    { stored: null, prefersDark: true, hash: '#environment' },
    { stored: JSON.stringify({ theme: 'indigo', mode: 'dark' }), prefersDark: false, hash: '#maps' },
    {
      stored: JSON.stringify({ theme: 'terracotta', mode: 'light' }),
      prefersDark: true,
      hash: '#field/a/b/c?view=deferred',
    },
    { stored: JSON.stringify({ theme: 'sky', mode: 'system' }), prefersDark: true, hash: '#fixture' },
    { stored: '{corrupted', prefersDark: false, hash: '#field' },
    { stored: JSON.stringify({ theme: 'invalid', mode: 'invalid' }), prefersDark: true, hash: '' },
    { throwOnRead: true, prefersDark: true, hash: '#field' },
    { throwOnGetter: true, prefersDark: true, hash: '#field' },
  ];

  for (const scenario of cases) {
    const dataset = runIndexPrepaintScript(scenario);
    let prefs = DEFAULT_APPEARANCE_PREFERENCES;
    if (!scenario.throwOnRead && !scenario.throwOnGetter && scenario.stored) {
      try {
        prefs = parseAppearancePreferences(JSON.parse(scenario.stored));
      } catch {
        prefs = DEFAULT_APPEARANCE_PREFERENCES;
      }
    }
    const expected = buildAppearanceSnapshot(prefs, scenario.prefersDark, scenario.hash);
    assert.deepEqual(dataset, {
      uiTheme: expected.theme,
      uiMode: expected.mode,
      uiResolvedMode: expected.resolvedMode,
      uiScene: expected.scene,
    });
  }
});

test('CSS foundation layers legacy styles safely and exposes all 4 themes x 2 modes x 2 scenes', () => {
  const foundation = readRepoFile('src/styles/ui-foundation.css');
  const tokens = readRepoFile('src/styles/tokens.css');

  const foundationNoComments = foundation.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(
    foundationNoComments,
    /@layer\s+legacy,\s*theme,\s*base,\s*ui-tokens,\s*ui-components,\s*utilities;/,
  );
  assert.match(foundationNoComments, /@import\s+"\.\.\/styles\.css"\s+layer\(legacy\);/);
  assert.equal(
    foundationNoComments.includes('tailwindcss/preflight'),
    false,
    'global preflight must not be imported',
  );

  for (const theme of APPEARANCE_THEMES) {
    assert.ok(tokens.includes(`[data-ui-theme='${theme}']`), `missing token block for theme ${theme}`);
  }
  for (const resolved of ['light', 'dark']) {
    assert.ok(
      tokens.includes(`[data-ui-resolved-mode='${resolved}']`),
      `missing token block for mode ${resolved}`,
    );
  }
  for (const scene of APPEARANCE_SCENES) {
    assert.ok(tokens.includes(`[data-ui-scene='${scene}']`), `missing token block for scene ${scene}`);
  }
  // Ensure native color-scheme stays scoped to [data-ui-root] so unmigrated legacy pages remain light.
  const darkBlock = tokens.match(/\[data-ui-resolved-mode='dark'\]\s*\{[\s\S]*?\}/);
  assert.ok(darkBlock, 'expected dark mode token block');
  assert.equal(darkBlock[0].includes('color-scheme:'), false);
});

test('cn and mergeBaseClassName deduplicate custom ui radius and shadow utilities', () => {
  assert.equal(cn('rounded-ui-md shadow-ui-card', 'rounded-ui-pill shadow-none'), 'rounded-ui-pill shadow-none');
  assert.equal(cn('bg-accent text-accent-fg', 'bg-surface-low text-ink'), 'bg-surface-low text-ink');

  const mergedStatic = mergeBaseClassName<{ pressed: boolean }>('px-2 rounded-ui-sm', 'px-4 rounded-ui-lg');
  assert.equal(mergedStatic, 'px-4 rounded-ui-lg');

  const mergedDynamic = mergeBaseClassName<{ pressed: boolean }>('px-2 bg-surface-base', state =>
    state.pressed ? 'bg-accent text-accent-fg' : undefined,
  );
  assert.equal(typeof mergedDynamic, 'function');
  if (typeof mergedDynamic === 'function') {
    assert.equal(mergedDynamic({ pressed: true }), 'px-2 bg-accent text-accent-fg');
    assert.equal(mergedDynamic({ pressed: false }), 'px-2 bg-surface-base');
  }
});

test('map background paperboards remain neutral white across all themes and color modes', () => {
  const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const matchingBlocks = (css: string, selectorPattern: RegExp) => {
    const blocks: { selector: string; body: string }[] = [];
    for (const match of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1].trim();
      if (selectorPattern.test(selector)) blocks.push({ selector, body: match[2] });
    }
    return blocks;
  };

  const fieldViewport = readRepoFile('src/components/field-map-viewport.css');
  const fieldPage = readRepoFile('src/components/field-page.css');
  const templateEditor = readRepoFile('src/components/map-template-editor.css');
  const bgLibrary = readRepoFile('src/components/hall-map-background-library.css');
  const tokens = stripComments(readRepoFile('src/styles/tokens.css'));

  for (const [name, css] of [
    ['field-map-viewport.css', fieldViewport],
    ['field-page.css', fieldPage],
  ] as const) {
    const blocks = matchingBlocks(css, /\.field-published-canvas\b/);
    assert.ok(blocks.length > 0, `${name} must style .field-published-canvas`);
    for (const block of blocks) {
      assert.match(block.body, /fill:\s*#fff(?:fff)?\b/i, `${name} ${block.selector} must fill neutral white`);
      assert.doesNotMatch(block.body, /fill:\s*var\(--ui-/i, `${name} ${block.selector} must not tint artboard with UI tokens`);
    }
  }
  assert.match(fieldViewport, /\.field-map-managed\s*\{[^}]*box-shadow:[^}]*var\(--ui-border-subtle\)/i);

  const artboardBlocks = matchingBlocks(templateEditor, /\.map-editor-artboard\b/);
  assert.ok(artboardBlocks.length > 0, 'map-template-editor.css must style .map-editor-artboard');
  for (const block of artboardBlocks) {
    assert.match(block.body, /fill:\s*#fff(?:fff)?\b/i, 'map editor artboard must remain neutral white');
    assert.doesNotMatch(block.body, /fill:\s*var\(--ui-/i, 'map editor artboard must not tint with UI tokens');
  }

  const thumbBlocks = matchingBlocks(bgLibrary, /\.hall-map-background-library-image(?::has\(img\)|\s+img)\b/);
  assert.ok(thumbBlocks.length > 0, 'hall-map-background-library.css must style image thumbnails');
  let sawWhiteThumbBg = false;
  for (const block of thumbBlocks) {
    for (const decl of block.body.matchAll(/background(?:-color)?\s*:\s*([^;]+)/gi)) {
      assert.match(decl[1].trim(), /^#fff(?:fff)?$/i, `thumbnail ${block.selector} background must stay pure white`);
      sawWhiteThumbBg = true;
    }
  }
  assert.ok(sawWhiteThumbBg, 'uploaded background thumbnails must explicitly set neutral white background');

  assert.equal(
    matchingBlocks(tokens, /\.map-ws\b|\.map-editor-page-root\b|\.group-editor-confirm\b/).length,
    0,
    'tokens.css must not lock map editor containers to light mode',
  );
});
