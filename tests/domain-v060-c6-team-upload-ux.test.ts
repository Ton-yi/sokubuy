import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  classifyDrag, clipboardHasImage, DEFAULT_GALLERY_CAPACITY, extractClipboardImageFiles, galleryRemaining,
  planImageIntake, shouldRouteDrawerPaste,
} from '../src/lib/image-drop-routing.ts';
import type { TeamProfile } from '../src/lib/team-profile.ts';
import type { TeamRow } from '../src/lib/workspace-selection.ts';

// C6 acceptance: stage 1 (pure helpers + ImageUpload) should be green; "[stage 2]" tests pin the team components.

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

let server: ViteDevServer;
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
});
after(() => server.close());

// ---------- fixtures ----------
const png = (name: string, body = name) => new File([body], name, { type: 'image/png' });
const jpg = (name: string, body = name) => new File([body], name, { type: 'image/jpeg' });
const txt = (name: string) => new File([name], name, { type: 'text/plain' });
const item = (kind: string, type: string, file: File | null) => ({ kind, type, getAsFile: () => file });

type LooseComponent = (props: Record<string, unknown>) => ReactNode;
type ProbeElement = { type: unknown; props: Record<string, unknown> };
const SKIP_EXPAND = new Set(['SafeMarkdown', 'FieldImageViewer', 'AccessSettingsEditor', 'DualAspectBannerCropDialog', 'AvatarCropDialog']);

function isProbeElement(node: unknown): node is ProbeElement {
  if (typeof node !== 'object' || node === null || !('type' in node) || !('props' in node)) return false;
  const props = (node as { props: unknown }).props;
  return typeof props === 'object' && props !== null;
}

// Walks an element tree, expanding plain function components so their handlers can be invoked after render.
function collect(node: unknown, match: (element: ProbeElement) => boolean, out: ProbeElement[], depth: number): void {
  if (depth > 80 || typeof node !== 'object' || node === null) return;
  if (Array.isArray(node)) { for (const child of node) collect(child, match, out, depth + 1); return; }
  if (!isProbeElement(node)) return;
  if (match(node)) out.push(node);
  const { type, props } = node;
  if (typeof type === 'function' && !SKIP_EXPAND.has(type.name) && !type.prototype?.isReactComponent) {
    let rendered: unknown;
    try { rendered = (type as (props: Record<string, unknown>) => unknown)(props); } catch { rendered = undefined; }
    if (rendered !== undefined) { collect(rendered, match, out, depth + 1); return; }
  }
  collect(props.children, match, out, depth + 1);
}

function probe(rootElement: ReactElement, match: (element: ProbeElement) => boolean): ProbeElement[] {
  const found: ProbeElement[] = [];
  renderToStaticMarkup(createElement(function Probe() { found.length = 0; collect(rootElement, match, found, 0); return null; }));
  return found;
}

function invoke(element: ProbeElement, name: string, event: unknown): unknown {
  const handler = element.props[name];
  assert.equal(typeof handler, 'function', `expected a ${name} handler`);
  return (handler as (event: unknown) => unknown)(event);
}

function dragEvent(types: string[], files: File[]) {
  const state = { prevented: false };
  const list = Object.assign([...files], { item: (index: number) => files[index] ?? null });
  const event = {
    preventDefault() { state.prevented = true; }, stopPropagation() {},
    dataTransfer: { types, files: list, items: [], dropEffect: 'none', effectAllowed: 'all' },
    currentTarget: { contains: () => false }, relatedTarget: null, target: null,
  };
  return { event, state };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function assertNoNestedButtons(html: string, label: string): void {
  let depth = 0;
  for (const match of html.matchAll(/<\/?button\b[^>]*>/gi)) {
    if (match[0].startsWith('</')) depth = Math.max(0, depth - 1);
    else { assert.equal(depth, 0, `${label}: nested <button> near ${match[0]}`); depth += 1; }
  }
}

const TEAM_OWNER = '22222222-2222-4222-8222-222222222221';
const TEAM_MEMBER = '22222222-2222-4222-8222-222222222223';
const IMG = (n: number) => `${TEAM_OWNER}/gallery/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa${String(n).padStart(2, '0')}.webp`;

const ownerTeam: TeamRow = {
  id: TEAM_OWNER, name: '松叶跑摊组', role: 'owner', membershipKind: 'member', shortCode: 'MATSU',
  summary: '东京综合同人展主攻东馆与企业摊', palette: 'pine', bannerMotif: 'comiket', iconInitial: '松',
  memberCount: 12, totalEventCount: 8, activeEventCount: 2, galleryCount: 2, profileRevision: 3,
};
const memberTeam: TeamRow = { ...ownerTeam, id: TEAM_MEMBER, name: '海滨协力队', role: 'member' };

function makeProfile(overrides: Partial<TeamProfile> = {}): TeamProfile {
  return {
    teamId: TEAM_OWNER, teamName: '松叶跑摊组', teamRole: 'owner', canEdit: true, shortCode: 'MATSU',
    summary: '东京综合同人展主攻东馆与企业摊', palette: 'pine', bannerMotif: 'comiket', iconInitial: '松',
    iconPath: null, bannerPath: null, bannerCrop: null, bioMarkdown: '## 跑摊说明',
    gallery: [{ path: IMG(1), caption: '东馆集合点' }, { path: IMG(2), caption: '企业摊动线图' }],
    revision: 3, memberCount: 12, totalEventCount: 8, activeEventCount: 2, updatedAt: '2026-12-16T08:00:00Z',
    ...overrides,
  };
}

async function emptyDraft(): Promise<Record<string, unknown>> {
  const flow = await server.ssrLoadModule('/src/lib/team-editor-flow.ts');
  return flow.emptyTeamEditorDraft('松叶跑摊组', '队长') as Record<string, unknown>;
}

async function loadImageUpload() {
  return (await server.ssrLoadModule('/src/components/ImageUpload.tsx') as typeof import('../src/components/ImageUpload.tsx')).default;
}

// ============================================================================
// Stage 1 — pure helpers
// ============================================================================

test('image-drop-routing stays pure: no React, no DOM globals', () => {
  const source = readSource('src/lib/image-drop-routing.ts');
  assert.doesNotMatch(source, /from\s+['"]react/);
  assert.doesNotMatch(source, /\b(?:document|window|navigator)\./);
});

test('extractClipboardImageFiles prefers files, falls back to file items, filters MIME and dedupes', () => {
  const a = png('a.png'), b = jpg('b.jpg'), c = png('c.png', 'cc');
  assert.deepEqual(extractClipboardImageFiles({ files: [a, txt('note.txt'), b] }), [a, b]);
  // Image files present: items are ignored entirely.
  assert.deepEqual(extractClipboardImageFiles({ files: [a], items: [item('file', 'image/png', c)] }), [a]);
  // Only non-images in files: fall back to items of kind "file" with an image MIME.
  assert.deepEqual(extractClipboardImageFiles({
    files: [txt('x.txt')],
    items: [item('string', 'text/plain', null), item('string', 'image/png', c), item('file', 'image/png', c),
      item('file', 'application/pdf', txt('doc.pdf')), item('file', 'image/jpeg', null)],
  }), [c]);
  assert.deepEqual(extractClipboardImageFiles({ files: [], items: [item('file', 'image/png', a), item('file', 'image/jpeg', b)] }), [a, b]);
  // Dedupe by identity and by name/size/type signature.
  assert.deepEqual(extractClipboardImageFiles({ files: [a, a, b] }), [a, b]);
  const twin1 = new File(['same'], 'shot.png', { type: 'image/png' });
  const twin2 = new File(['same'], 'shot.png', { type: 'image/png' });
  assert.deepEqual(extractClipboardImageFiles({ items: [item('file', 'image/png', twin1), item('file', 'image/png', twin2)] }), [twin1]);
  // Empty / missing clipboards.
  assert.deepEqual(extractClipboardImageFiles({}), []);
  assert.deepEqual(extractClipboardImageFiles({ files: null, items: null }), []);
  // ArrayLike (FileList-shaped) inputs are accepted.
  assert.deepEqual(extractClipboardImageFiles({ files: { length: 1, 0: a } }), [a]);
});

test('clipboardHasImage mirrors extractClipboardImageFiles; plain text is never an image', () => {
  assert.equal(clipboardHasImage({ files: [png('a.png')] }), true);
  assert.equal(clipboardHasImage({ files: [], items: [item('file', 'image/webp', new File(['w'], 'w.webp', { type: 'image/webp' }))] }), true);
  assert.equal(clipboardHasImage({ files: [], items: [item('string', 'text/plain', null), item('string', 'text/html', null)] }), false);
  assert.equal(clipboardHasImage({ files: [txt('a.txt')] }), false);
  assert.equal(clipboardHasImage({ items: [item('file', 'image/png', null)] }), false);
  assert.equal(clipboardHasImage({}), false);
});

test('classifyDrag gives internal reorder priority over external files', () => {
  assert.equal(classifyDrag(['Files'], null), 'external-files');
  assert.equal(classifyDrag(['text/plain', 'Files'], null), 'external-files');
  assert.equal(classifyDrag(['Files'], 'local:1'), 'internal-reorder');
  assert.equal(classifyDrag([], 'local:1'), 'internal-reorder');
  assert.equal(classifyDrag(null, ''), 'internal-reorder');
  assert.equal(classifyDrag(['text/plain', 'text/uri-list'], null), 'ignore');
  assert.equal(classifyDrag([], null), 'ignore');
  assert.equal(classifyDrag(null, null), 'ignore');
  assert.equal(classifyDrag(undefined, null), 'ignore');
  assert.equal(classifyDrag(new Set(['Files']), null), 'external-files');
  assert.equal(classifyDrag({ length: 1, 0: 'Files' }, null), 'external-files');
});

test('galleryRemaining clamps to [0, capacity] and defaults to 9', () => {
  assert.equal(DEFAULT_GALLERY_CAPACITY, 9);
  assert.equal(galleryRemaining(0), 9);
  assert.equal(galleryRemaining(2), 7);
  assert.equal(galleryRemaining(9), 0);
  assert.equal(galleryRemaining(12), 0);
  assert.equal(galleryRemaining(-3), 9);
  assert.equal(galleryRemaining(2, 5), 3);
  assert.equal(galleryRemaining(Number.NaN), 0);
});

test('planImageIntake single mode keeps the original one-image rules', () => {
  const a = png('a.png'), b = png('b.png');
  assert.deepEqual(planImageIntake([a], { remaining: Infinity, multiple: false }), { accepted: [a], rejectedType: 0, overflow: 0, notice: '' });
  assert.deepEqual(planImageIntake([a, b], { remaining: Infinity, multiple: false }),
    { accepted: [], rejectedType: 0, overflow: 2, notice: '请一次添加一张图片。' });
  // More than one file is rejected even when only one of them is an image (unchanged behavior).
  assert.equal(planImageIntake([a, txt('t.txt')], { remaining: Infinity, multiple: false }).notice, '请一次添加一张图片。');
  assert.deepEqual(planImageIntake([txt('t.txt')], { remaining: Infinity, multiple: false }),
    { accepted: [], rejectedType: 1, overflow: 0, notice: '请选择或粘贴图片。' });
  assert.equal(planImageIntake([], { remaining: Infinity, multiple: false }).notice, '请选择或粘贴图片。');
  // Untyped and octet-stream files are forwarded to content validation.
  const untyped = new File(['x'], 'map.heic', { type: '' });
  assert.deepEqual(planImageIntake([untyped], { remaining: 1, multiple: false }).accepted, [untyped]);
});

test('planImageIntake multiple mode truncates by remaining with an explicit notice', () => {
  const files = [png('1.png'), png('2.png'), png('3.png')];
  assert.deepEqual(planImageIntake(files, { remaining: 9, multiple: true, capacity: 9 }),
    { accepted: files, rejectedType: 0, overflow: 0, notice: '' });
  assert.deepEqual(planImageIntake(files, { remaining: 2, multiple: true, capacity: 9 }),
    { accepted: files.slice(0, 2), rejectedType: 0, overflow: 1, notice: '已添加 2 张，另有 1 张超出上限未添加（最多 9 张）。' });
  assert.equal(planImageIntake(files, { remaining: 2, multiple: true }).notice, '已添加 2 张，另有 1 张超出上限未添加。');

  const mixed = [png('a.png'), txt('x.txt'), jpg('b.jpg'), txt('y.txt'), png('c.png')];
  assert.deepEqual(planImageIntake(mixed, { remaining: 9, multiple: true, capacity: 9 }),
    { accepted: [mixed[0], mixed[2], mixed[4]], rejectedType: 2, overflow: 0, notice: '已添加 3 张，2 个非图片文件已跳过。' });
  assert.deepEqual(planImageIntake(mixed, { remaining: 1, multiple: true, capacity: 9 }), {
    accepted: [mixed[0]], rejectedType: 2, overflow: 2,
    notice: '已添加 1 张，另有 2 张超出上限未添加（最多 9 张），2 个非图片文件已跳过。',
  });

  assert.deepEqual(planImageIntake([txt('a.txt'), txt('b.txt')], { remaining: 9, multiple: true }),
    { accepted: [], rejectedType: 2, overflow: 0, notice: '请选择或粘贴图片。' });
  assert.equal(planImageIntake([], { remaining: 9, multiple: true }).notice, '请选择或粘贴图片。');
});

test('planImageIntake treats remaining <= 0 (and NaN) as full, floors fractions, and keeps its invariant', () => {
  const files = [png('1.png'), png('2.png'), txt('x.txt')];
  for (const remaining of [0, -2, Number.NaN]) {
    const plan = planImageIntake(files, { remaining, multiple: true, capacity: 9 });
    assert.deepEqual(plan.accepted, []);
    assert.equal(plan.notice, '已达上限（最多 9 张），无法继续添加图片。');
  }
  assert.equal(planImageIntake(files, { remaining: 0, multiple: true }).notice, '已达上限，无法继续添加图片。');
  assert.equal(planImageIntake([png('a.png')], { remaining: 0, multiple: false }).accepted.length, 0);
  assert.equal(planImageIntake(files, { remaining: 1.9, multiple: true }).accepted.length, 1);
  assert.equal(planImageIntake(files, { remaining: Infinity, multiple: true }).accepted.length, 2);

  const input = [png('a.png'), txt('b.txt'), png('c.png'), png('d.png')];
  const snapshot = [...input];
  for (const remaining of [0, 1, 2, 5]) {
    for (const multiple of [true, false]) {
      const plan = planImageIntake(input, { remaining, multiple });
      assert.equal(plan.accepted.length + plan.overflow + plan.rejectedType, input.length, `invariant @${remaining}/${multiple}`);
      if (!plan.accepted.length) assert.notEqual(plan.notice, '', 'empty intake always explains why');
    }
  }
  assert.deepEqual(input, snapshot, 'input array must not be mutated');
});

test('shouldRouteDrawerPaste only routes unhandled image pastes on image tabs', () => {
  for (const tab of ['basic', 'banner', 'gallery']) {
    assert.equal(shouldRouteDrawerPaste({ tab, defaultPrevented: false, hasImage: true }), true, tab);
    assert.equal(shouldRouteDrawerPaste({ tab, defaultPrevented: true, hasImage: true }), false, `${tab}: inner handled`);
    assert.equal(shouldRouteDrawerPaste({ tab, defaultPrevented: false, hasImage: false }), false, `${tab}: plain text`);
  }
  for (const tab of ['bio', 'passphrase', '', 'BASIC']) {
    assert.equal(shouldRouteDrawerPaste({ tab, defaultPrevented: false, hasImage: true }), false, tab);
  }
});

// ============================================================================
// Stage 1 — ImageUpload
// ============================================================================

test('ImageUpload single-file markup is unchanged: no multiple, paste bar intact, no compact/full/notice markers', async () => {
  const ImageUpload = await loadImageUpload();
  const markup = renderToStaticMarkup(createElement(ImageUpload, { onFile(_file: File) {} }));
  const fileInput = markup.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? '';
  assert.ok(fileInput, 'file input rendered');
  assert.doesNotMatch(fileInput, /multiple/);
  assert.match(fileInput, /accept="image\/\*"/);
  assert.match(markup, /^<div class="image-upload" aria-busy="false">/);
  assert.ok(markup.includes('将图片拖到这里，或点击上传'));
  assert.ok(markup.includes('点击此处，粘贴剪贴板图片'));
  assert.ok(markup.includes('⌘ / Ctrl + V'));
  assert.ok(markup.includes('aria-label="粘贴剪贴板图片"'));
  for (const marker of ['image-upload--compact', 'data-full', 'data-compact', 'image-upload-notice', 'image-upload-error', 'disabled=""']) {
    assert.ok(!markup.includes(marker), `single default must not contain ${marker}`);
  }
  assert.ok(countLines('src/components/ImageUpload.tsx') <= 160, 'ImageUpload.tsx stays compact (~150 lines)');
});

test('ImageUpload multiple / compact / maxFiles=0 variants', async () => {
  const ImageUpload = await loadImageUpload();
  const multi = renderToStaticMarkup(createElement(ImageUpload, { multiple: true, maxFiles: 5, onFiles(_files: File[]) {} }));
  assert.match(multi.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? '', /multiple=""/);
  assert.doesNotMatch(multi.match(/<button[^>]*class="image-upload-drop"[^>]*>/)?.[0] ?? '', /disabled=""/);

  const compact = renderToStaticMarkup(createElement(ImageUpload, { compact: true, className: 'team-x', onFile(_file: File) {} }));
  assert.match(compact, /class="image-upload image-upload--compact team-x"/);
  assert.ok(compact.includes('⌘ / Ctrl + V'));

  const full = renderToStaticMarkup(createElement(ImageUpload, { multiple: true, maxFiles: 0, capacity: 9, onFiles(_files: File[]) {} }));
  const dropButton = full.match(/<button[^>]*class="image-upload-drop"[^>]*>/)?.[0] ?? '';
  assert.match(dropButton, /disabled=""/);
  assert.match(dropButton, /data-full="true"/);
  assert.ok(full.includes('已达图片上限'));
  assert.match(full.match(/<input[^>]*type="text"[^>]*>/)?.[0] ?? '', /disabled=""/);

  const css = readSource('src/components/image-upload.css');
  assert.match(css, /\.image-upload--compact \.image-upload-drop\s*\{[^}]*min-height:/);
  assert.match(css, /\.image-upload-notice\s*\{/);
});

test('ImageUpload multiple drop truncates via planImageIntake and reports a non-alert notice', async () => {
  const ImageUpload = await loadImageUpload();
  const received: File[][] = [];
  const notices: string[] = [];
  const [rootEl] = probe(createElement(ImageUpload, {
    multiple: true, maxFiles: 2, capacity: 9,
    onFiles: (files: File[]) => { received.push(files); },
    onNotice: (notice: string) => { notices.push(notice); },
  }), element => typeof element.props.onDrop === 'function');
  assert.ok(rootEl);
  const files = [png('1.png'), png('2.png'), txt('x.txt'), png('3.png')];
  const drop = dragEvent(['Files'], files);
  invoke(rootEl, 'onDrop', drop.event);
  await flush();
  assert.equal(drop.state.prevented, true);
  assert.deepEqual(received, [files.slice(0, 2)]);
  assert.deepEqual(notices, ['已添加 2 张，另有 1 张超出上限未添加（最多 9 张），1 个非图片文件已跳过。']);

  // Non-file drags (e.g. internal reorder) are left alone.
  const internal = dragEvent(['text/plain'], []);
  invoke(rootEl, 'onDrop', internal.event);
  assert.equal(internal.state.prevented, false);

  // A full uploader never forwards files.
  const blockedReceived: File[][] = [];
  const [fullRoot] = probe(createElement(ImageUpload, { multiple: true, maxFiles: 0, onFiles: (next: File[]) => { blockedReceived.push(next); } }),
    element => typeof element.props.onDrop === 'function');
  invoke(fullRoot, 'onDrop', dragEvent(['Files'], [png('z.png')]).event);
  await flush();
  assert.deepEqual(blockedReceived, []);
});

test('ImageUpload paste uses extractClipboardImageFiles and always marks the event handled', async () => {
  const ImageUpload = await loadImageUpload();
  const received: File[][] = [];
  const [pasteEl] = probe(createElement(ImageUpload, { multiple: true, onFiles: (files: File[]) => { received.push(files); } }),
    element => typeof element.props.onPaste === 'function');
  assert.ok(pasteEl);
  const shot = png('shot.png');
  let prevented = false;
  invoke(pasteEl, 'onPaste', { preventDefault() { prevented = true; },
    clipboardData: { files: [], items: [item('string', 'text/plain', null), item('file', 'image/png', shot)] } });
  await flush();
  assert.equal(prevented, true);
  assert.deepEqual(received, [[shot]]);

  const single: File[] = [];
  const [singlePaste] = probe(createElement(ImageUpload, { onFile: (file: File) => { single.push(file); } }),
    element => typeof element.props.onPaste === 'function');
  let textPrevented = false;
  invoke(singlePaste, 'onPaste', { preventDefault() { textPrevented = true; },
    clipboardData: { files: [], items: [item('string', 'text/plain', null)] } });
  await flush();
  assert.equal(textPrevented, true, 'paste bar swallows text so the drawer does not double-handle');
  assert.deepEqual(single, []);
});

// ============================================================================
// Regression guards (green now, must stay green)
// ============================================================================

test('team editor 5-tab bar keeps its overflow guards', () => {
  const css = readSource('src/components/teams/team-editor.css');
  const tabsRule = css.match(/\.team-editor-tabs\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(tabsRule, /overflow-y:\s*hidden/);
  assert.match(tabsRule, /overflow-x:\s*auto/);
  assert.match(tabsRule, /flex-shrink:\s*0/);
  const tabRule = css.match(/\.team-editor-tabs \[role='tab'\]\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(tabRule, /flex-shrink:\s*0/);
  assert.match(tabRule, /white-space:\s*nowrap/);
});

test('team editor mobile: tab-bar swipes never pan the dialog viewport, popup or body sideways', () => {
  const css = readSource('src/components/teams/team-editor.css');
  const rule = (selector: RegExp) => css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
  const viewport = rule(/:has\(> \.team-editor-popup\)/);
  assert.match(viewport, /overflow-x:\s*hidden/);
  assert.match(viewport, /overscroll-behavior:\s*contain/);
  const popup = rule(/\.team-editor-popup(?= \{ overscroll)/);
  assert.match(popup, /overscroll-behavior:\s*contain/);
  assert.match(popup, /touch-action:\s*pan-y/);
  const body = rule(/\.team-editor-popup \.team-editor-body/);
  assert.match(body, /overflow-x:\s*hidden/);
  assert.match(body, /overscroll-behavior-x:\s*none/);
  assert.match(body, /touch-action:\s*pan-y/);
  const tabs = rule(/\.team-editor-tabs/);
  assert.match(tabs, /touch-action:\s*pan-x/);
  assert.match(tabs, /overscroll-behavior-x:\s*contain/);
  assert.match(readSource('src/components/teams/TeamEditorDrawer.tsx'), /<DialogScrollBody[^>]*className="team-editor-body"/);
});

test('line budget: team components and ImageUpload stay within 420 lines', () => {
  for (const rel of [
    'src/components/ImageUpload.tsx',
    'src/components/teams/TeamBasicTab.tsx',
    'src/components/teams/TeamBannerTab.tsx',
    'src/components/teams/TeamGalleryEditor.tsx',
    'src/components/teams/TeamProfileShowcase.tsx',
    'src/components/teams/TeamEditorDrawer.tsx', // 354 lines before C6
  ]) {
    assert.ok(existsSync(new URL(rel, root)), `${rel} exists`);
    const lines = countLines(rel);
    assert.ok(lines <= 420, `${rel} has ${lines} lines (limit 420)`);
  }
});

// ============================================================================
// Stage 2 — team components (expected red until implemented)
// ============================================================================

const importsFrom = (source: string, spec: string) =>
  new RegExp(`(?:from\\s+|import\\(\\s*)['"]${spec.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}['"]`).test(source);

test('[stage 2] TeamBasicTab: ImageUpload + 1:1 AvatarCropDialog; create-only collapsible banner section', async () => {
  const source = readSource('src/components/teams/TeamBasicTab.tsx');
  assert.ok(importsFrom(source, '../ImageUpload.tsx'), 'TeamBasicTab imports ImageUpload');
  assert.match(source, /<ImageUpload\b/);
  assert.ok(importsFrom(source, '../AvatarCropDialog.tsx'), 'TeamBasicTab uses AvatarCropDialog (static or lazy)');

  const TeamBasicTab = (await server.ssrLoadModule('/src/components/teams/TeamBasicTab.tsx')).default as LooseComponent;
  const draft = await emptyDraft();
  const common = {
    draft, onPatch: (_patch: unknown) => {},
    // Suggested optional banner props for the create-mode section; harmless if named differently.
    onPickBanner: (_file: File) => {}, bannerDecoding: false, bannerError: '',
  };
  const create = renderToStaticMarkup(createElement(TeamBasicTab, { ...common, mode: 'create' }));
  const details = create.match(/<details\b[^>]*>[\s\S]*?<\/details>/)?.[0] ?? '';
  assert.ok(details, 'create mode renders a <details> section');
  assert.match(details, /<summary\b[^>]*>[\s\S]*?顺手设定团队横幅（可选）[\s\S]*?<\/summary>/);
  assert.doesNotMatch(details.match(/<details\b[^>]*>/)?.[0] ?? '', /\sopen=/, 'collapsed by default');
  assert.ok(details.includes('image-upload-drop'), 'banner section embeds ImageUpload');
  assert.ok((create.match(/class="image-upload-drop"/g) ?? []).length >= 2, 'icon + banner uploaders in create mode');
  assert.ok(create.includes('点击此处，粘贴剪贴板图片'));
  assertNoNestedButtons(create, 'TeamBasicTab(create)');

  const edit = renderToStaticMarkup(createElement(TeamBasicTab, { ...common, mode: 'edit' }));
  assert.ok(!edit.includes('顺手设定团队横幅'), 'edit mode has no banner shortcut section');
  assert.ok(edit.includes('image-upload-drop'), 'edit mode still uses ImageUpload for the icon');
  const iconInput = edit.match(/<div class="image-upload[^"]*"[\s\S]*?<input[^>]*type="file"[^>]*>/)?.[0] ?? '';
  assert.doesNotMatch(iconInput.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? '', /multiple/, 'icon upload is single-file');
});

test('[stage 2] TeamEditorDrawer: root container routes pastes through shouldRouteDrawerPaste', () => {
  const source = readSource('src/components/teams/TeamEditorDrawer.tsx');
  assert.ok(importsFrom(source, '../../lib/image-drop-routing.ts'), 'imports image-drop-routing');
  assert.match(source, /shouldRouteDrawerPaste\(/);
  assert.match(source, /clipboardHasImage|extractClipboardImageFiles/);
  const start = source.indexOf('<DialogContent');
  const end = source.indexOf('<DialogCompactHeader');
  assert.ok(start >= 0 && end > start, 'DialogContent precedes the header');
  assert.match(source.slice(start, end), /onPaste=\{/, 'onPaste is attached on the drawer root (DialogContent or its first wrapper)');
});

test('[stage 2] TeamProfileShowcase: canEdit exposes banner/basic/gallery/bio shortcuts that open the matching tab', async () => {
  const TeamProfileShowcase = (await server.ssrLoadModule('/src/components/teams/TeamProfileShowcase.tsx')).default as LooseComponent;
  const assetUrls = new Map([[IMG(1), 'https://cdn.example.test/1.webp'], [IMG(2), 'https://cdn.example.test/2.webp']]);
  const edits: string[] = [];
  const ownerProps = { team: ownerTeam, profile: makeProfile(), assetUrls, onEdit: (tab?: string) => { edits.push(tab ?? ''); }, onOpenMaps: () => {} };

  const ownerHtml = renderToStaticMarkup(createElement(TeamProfileShowcase, ownerProps));
  for (const tab of ['banner', 'basic', 'gallery', 'bio']) {
    assert.ok(ownerHtml.includes(`data-edit-shortcut="${tab}"`), `owner sees ${tab} shortcut`);
  }
  assertNoNestedButtons(ownerHtml, 'TeamProfileShowcase(owner)');

  const shortcuts = probe(createElement(TeamProfileShowcase, ownerProps), element => typeof element.props['data-edit-shortcut'] === 'string');
  assert.deepEqual([...new Set(shortcuts.map(element => element.props['data-edit-shortcut']))].sort(), ['banner', 'basic', 'bio', 'gallery']);
  for (const shortcut of shortcuts) {
    edits.length = 0;
    invoke(shortcut, 'onClick', { preventDefault() {}, stopPropagation() {}, currentTarget: {} });
    assert.deepEqual(edits, [shortcut.props['data-edit-shortcut']], 'shortcut opens its own tab');
  }

  const memberHtml = renderToStaticMarkup(createElement(TeamProfileShowcase, {
    ...ownerProps, team: memberTeam, profile: makeProfile({ teamId: TEAM_MEMBER, teamName: '海滨协力队', teamRole: 'member', canEdit: false }),
  }));
  assert.ok(!memberHtml.includes('data-edit-shortcut'), 'member without edit rights sees no shortcuts');
  const noHandler = renderToStaticMarkup(createElement(TeamProfileShowcase, { ...ownerProps, onEdit: undefined }));
  assert.ok(!noHandler.includes('data-edit-shortcut'), 'no onEdit → no shortcuts');
});

test('[stage 2] TeamBannerTab: ImageUpload plus clickable, droppable 16:9 / 9:16 previews', async () => {
  const source = readSource('src/components/teams/TeamBannerTab.tsx');
  assert.ok(importsFrom(source, '../ImageUpload.tsx'), 'TeamBannerTab imports ImageUpload');
  assert.match(source, /<ImageUpload\b/);

  const TeamBannerTab = (await server.ssrLoadModule('/src/components/teams/TeamBannerTab.tsx')).default as LooseComponent;
  const picked: File[] = [];
  const props = {
    draft: await emptyDraft(), bannerUrl: undefined, decoding: false, error: '', disabled: false,
    onPickFile: (file: File) => { picked.push(file); }, onRecrop: () => {}, onReset: () => {},
  };
  const markup = renderToStaticMarkup(createElement(TeamBannerTab, props));
  assert.ok(markup.includes('image-upload-drop'));
  for (const kind of ['desktop', 'mobile']) {
    const tag = markup.match(new RegExp(`<([a-z]+)\\b[^>]*data-banner-preview="${kind}"[^>]*>`));
    assert.ok(tag, `${kind} preview rendered`);
    assert.ok(tag[1] === 'button' || (/role="button"/.test(tag[0]) && /tabindex="0"/.test(tag[0])), `${kind} preview is a button`);
  }
  assertNoNestedButtons(markup, 'TeamBannerTab');

  const previews = probe(createElement(TeamBannerTab, props), element => typeof element.props['data-banner-preview'] === 'string');
  assert.deepEqual([...new Set(previews.map(element => element.props['data-banner-preview']))].sort(), ['desktop', 'mobile']);
  for (const preview of previews) {
    assert.equal(typeof preview.props.onClick, 'function', 'preview is clickable');
    const over = dragEvent(['Files'], []);
    invoke(preview, 'onDragOver', over.event);
    assert.equal(over.state.prevented, true, 'file drags are accepted over the preview');

    picked.length = 0;
    const image = png(`${String(preview.props['data-banner-preview'])}.png`);
    invoke(preview, 'onDrop', dragEvent(['Files'], [image]).event);
    await flush();
    assert.deepEqual(picked, [image], 'dropping an image on a preview picks it as the banner master');

    picked.length = 0;
    invoke(preview, 'onDrop', dragEvent(['text/plain'], []).event);
    await flush();
    assert.deepEqual(picked, [], 'non-file drags are ignored');
  }
});

test('[stage 2] TeamGalleryEditor: multiple ImageUpload bound to remaining slots, drag routing, lazy viewer', async () => {
  const source = readSource('src/components/teams/TeamGalleryEditor.tsx');
  assert.ok(importsFrom(source, '../ImageUpload.tsx'), 'TeamGalleryEditor imports ImageUpload');
  assert.match(source, /<ImageUpload\b/); // `multiple` is checked on the rendered element below.
  assert.match(source, /\bclassifyDrag\(/);
  assert.match(source, /\b(?:galleryRemaining|planImageIntake)\(/);
  assert.ok(importsFrom(source, '../../lib/image-drop-routing.ts'));
  assert.match(source, /lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\.\/FieldImageViewer\.tsx['"]\s*\)\s*\)/, 'FieldImageViewer is lazy-loaded');
  assert.doesNotMatch(source, /import\s+FieldImageViewer\b/, 'no static default import of FieldImageViewer');
  assert.doesNotMatch(source, /import\s*\{[^}]*\bFieldImageViewer\b[^}]*\}\s*from/, 'no static named import of FieldImageViewer');

  const ImageUpload = await loadImageUpload();
  const TeamGalleryEditor = (await server.ssrLoadModule('/src/components/teams/TeamGalleryEditor.tsx')).default as LooseComponent;
  const teamProfile = await server.ssrLoadModule('/src/lib/team-profile.ts');
  assert.equal(teamProfile.TEAM_GALLERY_MAX_ITEMS, DEFAULT_GALLERY_CAPACITY);

  const remote = (n: number) => ({ id: `remote:${IMG(n)}`, kind: 'remote', path: IMG(n), caption: '' });
  const changes: unknown[][] = [];
  const twoProps = { items: [remote(1), remote(2)], assetUrls: new Map<string, string>(), onChange: (next: unknown[]) => { changes.push(next); } };
  const [upload] = probe(createElement(TeamGalleryEditor, twoProps), element => element.type === ImageUpload);
  assert.ok(upload, 'gallery renders ImageUpload');
  assert.equal(upload.props.multiple, true);
  assert.equal(upload.props.maxFiles, 7);
  const added = [png('n1.png'), png('n2.png')];
  await (upload.props.onFiles as (files: File[]) => unknown)(added);
  const last = changes.at(-1) as Array<{ kind: string; file?: File; caption: string }> | undefined;
  assert.ok(last, 'onFiles appends to the gallery');
  assert.equal(last.length, 4);
  assert.deepEqual(last.slice(2).map(entry => [entry.kind, entry.file, entry.caption]), [['local', added[0], ''], ['local', added[1], '']]);

  const fullProps = { ...twoProps, items: Array.from({ length: 9 }, (_, index) => remote(index + 1)) };
  const [fullUpload] = probe(createElement(TeamGalleryEditor, fullProps), element => element.type === ImageUpload);
  assert.ok(fullUpload, 'full gallery keeps the uploader visible but disabled');
  assert.equal(fullUpload.props.maxFiles, 0);
  const fullMarkup = renderToStaticMarkup(createElement(TeamGalleryEditor, fullProps));
  assert.match(fullMarkup.match(/<button[^>]*class="image-upload-drop"[^>]*>/)?.[0] ?? '', /disabled=""/);
  assertNoNestedButtons(fullMarkup, 'TeamGalleryEditor(full)');
});

// ============================================================================
// Regression — format filter runs before the slot cap
// ============================================================================

const gif = (name: string) => new File([name], name, { type: 'image/gif' });
const storableOnly = (mime: string) => ['image/jpeg', 'image/png', 'image/webp'].includes(mime);
const STORABLE_HINT = '（仅限 JPG、PNG、WebP）';

test('planImageIntake applies acceptsType before truncating to remaining', () => {
  const anim = gif('anim.gif'), photo = jpg('photo.jpg');
  const plan = planImageIntake([anim, photo], { remaining: 1, multiple: true, capacity: 9, acceptsType: storableOnly });
  assert.deepEqual(plan.accepted, [photo]);
  assert.equal(plan.overflow, 0);
  assert.equal(plan.rejectedType, 1);
  assert.match(plan.notice, /格式不支持/);
  assert.doesNotMatch(plan.notice, /超出上限/);
  assert.equal(plan.notice, '已添加 1 张，1 张格式不支持的图片已跳过。');

  // Only unsupported images: the format, not "please pick an image", explains the empty intake.
  assert.deepEqual(planImageIntake([anim], { remaining: 3, multiple: true, acceptsType: storableOnly, formatHint: STORABLE_HINT }),
    { accepted: [], rejectedType: 1, overflow: 0, notice: `1 张格式不支持的图片已跳过${STORABLE_HINT}。` });

  // Overflow, unsupported formats and non-images are counted separately; the invariant holds.
  const mixed = [anim, png('1.png'), txt('x.txt'), jpg('2.jpg'), gif('b.gif')];
  const mixedPlan = planImageIntake(mixed, { remaining: 1, multiple: true, capacity: 9, acceptsType: storableOnly, formatHint: STORABLE_HINT });
  assert.deepEqual(mixedPlan, {
    accepted: [mixed[1]], rejectedType: 3, overflow: 1,
    notice: `已添加 1 张，另有 1 张超出上限未添加（最多 9 张），2 张格式不支持的图片已跳过${STORABLE_HINT}，1 个非图片文件已跳过。`,
  });
  assert.equal(mixedPlan.accepted.length + mixedPlan.overflow + mixedPlan.rejectedType, mixed.length);

  // Default filter is unchanged: any image MIME passes, and a full target still reports the limit.
  assert.deepEqual(planImageIntake([anim], { remaining: 1, multiple: false }).accepted, [anim]);
  assert.equal(planImageIntake([anim, photo], { remaining: 0, multiple: true, capacity: 9, acceptsType: storableOnly }).notice,
    '已达上限（最多 9 张），无法继续添加图片。');
});

test('ImageUpload forwards acceptsType so drops fill free slots with valid images', async () => {
  const ImageUpload = await loadImageUpload();
  const received: File[][] = [];
  const notices: string[] = [];
  const [rootEl] = probe(createElement(ImageUpload, {
    multiple: true, maxFiles: 1, capacity: 9, acceptsType: storableOnly, formatHint: STORABLE_HINT,
    onFiles: (files: File[]) => { received.push(files); },
    onNotice: (notice: string) => { notices.push(notice); },
  }), element => typeof element.props.onDrop === 'function');
  assert.ok(rootEl);
  const anim = gif('anim.gif'), photo = jpg('photo.jpg');
  invoke(rootEl, 'onDrop', dragEvent(['Files'], [anim, photo]).event);
  await flush();
  assert.deepEqual(received, [[photo]]);
  assert.deepEqual(notices, [`已添加 1 张，1 张格式不支持的图片已跳过${STORABLE_HINT}。`]);

  // Without acceptsType the uploader keeps the default image filter (GIF accepted, JPEG overflows).
  const plain: File[][] = [];
  const [plainRoot] = probe(createElement(ImageUpload, { multiple: true, maxFiles: 1, onFiles: (files: File[]) => { plain.push(files); } }),
    element => typeof element.props.onDrop === 'function');
  invoke(plainRoot, 'onDrop', dragEvent(['Files'], [anim, photo]).event);
  await flush();
  assert.deepEqual(plain, [[anim]]);
});

test('TeamGalleryEditor: with 8 images, uploader and grid drops of [GIF, JPEG] add the JPEG', async () => {
  const TeamGalleryEditor = (await server.ssrLoadModule('/src/components/teams/TeamGalleryEditor.tsx')).default as LooseComponent;
  const remote = (n: number) => ({ id: `remote:${IMG(n)}`, kind: 'remote', path: IMG(n), caption: '' });
  const changes: Array<Array<{ kind: string; file?: File }>> = [];
  const props = {
    items: Array.from({ length: 8 }, (_, index) => remote(index + 1)), assetUrls: new Map<string, string>(),
    onChange: (next: Array<{ kind: string; file?: File }>) => { changes.push(next); },
  };
  const anim = gif('anim.gif'), photo = jpg('photo.jpg');

  const [uploaderRoot] = probe(createElement(TeamGalleryEditor, props), element =>
    element.type === 'div' && typeof element.props.onDrop === 'function' && String(element.props.className ?? '').includes('image-upload'));
  assert.ok(uploaderRoot, 'gallery uploader root found');
  invoke(uploaderRoot, 'onDrop', dragEvent(['Files'], [anim, photo]).event);
  await flush();
  const viaUploader = changes.at(-1);
  assert.ok(viaUploader, 'uploader drop appends');
  assert.equal(viaUploader.length, 9);
  assert.equal(viaUploader.at(-1)?.file, photo);

  changes.length = 0;
  const [grid] = probe(createElement(TeamGalleryEditor, props), element => element.type === 'ol' && typeof element.props.onDrop === 'function');
  assert.ok(grid, 'gallery grid found');
  invoke(grid, 'onDrop', dragEvent(['Files'], [anim, photo]).event);
  const viaGrid = changes.at(-1);
  assert.ok(viaGrid, 'grid drop appends');
  assert.equal(viaGrid.length, 9);
  assert.equal(viaGrid.at(-1)?.file, photo);
});
