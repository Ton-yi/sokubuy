import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectTemplateImportFile, readTemplateImport } from '../src/lib/map-template-package.ts';
import { createZipArchive } from '../src/lib/zip-container.ts';

const format = 'stallrun.map-template-package.v2';
const template = { format: 'stallrun.map-template.v1', name: 'North hall',
  numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] };

async function archive(files: Record<string, unknown>) {
  const bytes = await createZipArchive(Object.entries(files).map(([name, value]) => ({
    name, data: new TextEncoder().encode(JSON.stringify(value)),
  })));
  return new File([new Uint8Array(bytes)], 'maps.zip', { type: 'application/zip' });
}

test('direct import rejects a missing manifest template even if another template.json exists', async () => {
  const file = await archive({
    'manifest.json': { format, template: 'north.json' },
    'backup/template.json': { ...template, name: 'South hall' },
  });
  await assert.rejects(inspectTemplateImportFile(file), /模板|template/i);
});

test('automatic direct import rejects a missing declared raster; explicit geometry-only mode still works', async () => {
  const file = await archive({
    'manifest.json': { format, template: 'map.json', image: { path: 'north.png', type: 'image/png' } },
    'map.json': { ...template, background: { name: 'north.png', width: 2, height: 2, opacity: 1 } },
  });
  await assert.rejects(inspectTemplateImportFile(file), /底图/);
  assert.equal((await readTemplateImport(file, false)).template.name, 'North hall');
});

test('a single wrapped package resolves its manifest relative to the enclosing directory', async () => {
  const file = await archive({
    'North/manifest.json': { format, template: 'maps/north.json' },
    'North/maps/north.json': template,
    'North/backup/template.json': { ...template, name: 'Old hall' },
  });
  assert.equal((await inspectTemplateImportFile(file)).template.name, 'North hall');
});

test('a manifestless ZIP cannot silently choose between two nested hall templates', async () => {
  const file = await archive({ 'North/template.json': template, 'South/template.json': { ...template, name: 'South hall' } });
  await assert.rejects(inspectTemplateImportFile(file), /模板|template/i);
  assert.equal((await inspectTemplateImportFile(await archive({ 'North/template.json': template }))).template.name, 'North hall');
});
test('a wrapped geometry-only export does not claim a raster from a sibling directory', async () => {
  const file = await archive({ 'North/template.json': template, 'Old/background.png': 'unrelated attachment' });
  const imported = await inspectTemplateImportFile(file);
  assert.equal(imported.image, undefined);
  assert.equal(imported.template.name, 'North hall');
});
