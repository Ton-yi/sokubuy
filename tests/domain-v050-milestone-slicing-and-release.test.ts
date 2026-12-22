import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const components = join(root, 'src/components');
const entries = {
  LiveFieldPage: 'live-field',
  CustomerPortalPage: 'customer-portal',
  TweetAiAutofillPanel: 'tweet-ai',
  MapDraftWorkbench: 'map-workbench',
  TaskManagementPage: 'task-management',
};
const latestMigration = '20261214040000_v050_comiket_30k_sparse_catalog_and_map_replace.sql';
const read = (file: string) => readFileSync(file, 'utf8');
const lineCount = (file: string) => read(file).replace(/\r?\n$/, '').split(/\r?\n/).length;

function modulesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return modulesUnder(file);
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [file] : [];
  });
}

// Include re-exports, type dependencies and literal dynamic imports, including
// paths that leave the new directory and return through an existing module.
const dependencies = new Map<string, string[]>();
function localImports(file: string): string[] {
  const cached = dependencies.get(file);
  if (cached) return cached;
  const result: string[] = [];
  for (const { fileName: specifier } of ts.preProcessFile(read(file), true, true).importedFiles) {
    if (!specifier.startsWith('.')) continue;
    const target = resolve(dirname(file), specifier);
    const stem = target.replace(/\.[cm]?jsx?$/, '');
    const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs'];
    const candidates = [
      ...(extensions.includes(extname(target)) ? [target] : []),
      ...extensions.map(ext => stem + ext),
      ...extensions.map(ext => join(target, 'index' + ext)),
    ];
    const found = candidates.find(candidate => existsSync(candidate));
    if (found) result.push(found);
  }
  dependencies.set(file, result);
  return result;
}

function assertAcyclic(start: string) {
  const visited = new Set<string>();
  function visit(file: string, path: string[]) {
    for (const next of localImports(file)) {
      if (next === start) assert.fail([...path, next].map(p => relative(root, p)).join(' -> '));
      if (visited.has(next)) continue;
      visited.add(next);
      visit(next, [...path, next]);
    }
  }
  visit(start, [start]);
}

for (const [entry, folder] of Object.entries(entries)) {
  const shell = join(components, entry + '.tsx');
  test(entry + ' stays below 1,200 lines', () => {
    const count = lineCount(shell);
    assert.ok(count < 1200, entry + ' has ' + count + ' lines');
  });
  test(folder + ' contains bounded, acyclic modules', () => {
    const files = modulesUnder(join(components, folder));
    assert.ok(files.length > 0, folder + ' is empty');
    for (const file of files) {
      const count = lineCount(file);
      assert.ok(count <= 500, relative(root, file) + ' has ' + count + ' lines');
    }
    [shell, ...files].forEach(assertAcyclic);
  });
}

test('manifest and both lockfile versions stay synchronized across releases', () => {
  const manifest = JSON.parse(read(join(root, 'package.json')));
  const lock = JSON.parse(read(join(root, 'package-lock.json')));
  assert.equal(manifest.version, lock.version);
  assert.equal(manifest.version, lock.packages[''].version);
  assert.match(manifest.version, /^0\.[5-9]\.\d+$/);
});

test('roadmap preserves archived v0.4 and v0.5 milestones and renders the current release card', () => {
  const source = read(join(components, 'PublicShowcasePages.tsx'));
  const zhData = read(join(root, 'src/i18n/showcase-zh.ts'));
  const milestones = zhData.match(/milestones:\s*\[[\s\S]*?\n    \],/)?.[0] ?? '';
  assert.match(milestones, /v:\s*['"]v0\.4['"],\s*title:\s*['"]AI 录单、公开招单与媒体网关['"]/);
  assert.match(milestones, /v:\s*['"]v0\.5['"],\s*title:\s*['"][^'"]*(三万|30,?000)[^'"]*['"]/);
  assert.match(source, /copy\.milestones\.map\([\s\S]*?showcase-stage is-done/);
  const card = source.match(/<li className="showcase-stage is-current">[\s\S]*?<\/li>/)?.[0] ?? '';
  assert.match(card, /v\{appVersion\}/);
  assert.match(card, /<h2>\{copy\.current\.title\}<\/h2>/);
  const currentBlock = zhData.match(/current:\s*\{[\s\S]*?\n    \},/)?.[0] ?? '';
  assert.doesNotMatch(currentBlock, /AI 录单、公开招单与媒体网关/);
});

test('release log and handoff documents preserve the v0.5.0 baseline record', () => {
  const log = read(join(root, 'docs/release-log.md'));
  assert.match(log, /\| v0\.5\.0 \| \S/);
  for (const file of ['handoff.md', 'implementation-status.md']) {
    const doc = read(join(root, 'docs', file));
    assert.match(doc, /v0\.5\.0/);
    assert.ok(doc.includes(latestMigration), file + ' lacks the v0.5.0 latest applied migration');
  }
});
