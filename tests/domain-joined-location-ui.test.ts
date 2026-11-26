import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { CloudDemandPreviewRow } from '../src/lib/cloud-demand.ts';

let server: ViteDevServer;
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
});
after(() => server.close());

test('the location form accepts its existing long joined code and limits newly edited input to 80 characters', async () => {
  const { LocationBoothInput } = await server.ssrLoadModule('/src/components/FieldTaskLocationEditor.tsx') as
    typeof import('../src/components/FieldTaskLocationEditor.tsx');
  const initialCode = 'X'.repeat(75) + '-01·02';
  function accepts(code: string) {
    const input = renderToStaticMarkup(createElement(LocationBoothInput, { initialCode, code, onChange() {}, disabled: false }));
    assert.ok(input.includes('required=""'));
    const pattern = / pattern="([^"]+)"/u.exec(input)?.[1];
    const maxLength = / maxLength="(\d+)"/iu.exec(input);
    return (!maxLength || code.length <= Number(maxLength[1])) && (!pattern || new RegExp('^(?:' + pattern + ')$', 'v').test(code));
  }
  assert.equal(initialCode.length, 81);
  assert.ok(accepts(initialCode), 'day-only and photo-only edits retain the prefilled label');
  assert.ok(accepts('𠀀'.repeat(80)));
  assert.equal(accepts('Y'.repeat(81)), false);
});

test('import review renders the source spelling and the resolved joined display under their respective labels', async () => {
  const { DemandPreviewLocations } = await server.ssrLoadModule('/src/components/CloudDemandImport.tsx') as
    typeof import('../src/components/CloudDemandImport.tsx');
  const match = { eventBoothId: 'a', joinedBoothBId: 'b', boothCode: 'A-01·02', hallName: 'East', venueName: 'Tokyo' };
  const row: CloudDemandPreviewRow = { ...match, boothCode: 'A02/A01', candidates: [match], day: 1,
    externalRequestId: 'id', boothRef: 'ref', customerName: 'Buyer', itemName: 'Book', quantityRequested: 1,
    unitLabel: '件', maxUnitPriceMinor: null, status: 'ready' };
  const html = renderToStaticMarkup(createElement(DemandPreviewLocations, { row }));
  assert.match(html, /<p>原始摊位 · 第 1 天 · Tokyo · East · A02\/A01<\/p>/u);
  assert.match(html, /<p>匹配摊位 · 第 1 天 · Tokyo · East · A-01·02<\/p>/u);
});
