import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('map sheets announce a modal dialog only at the high stop with covered navigation', async () => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { FieldSheet } = await server.ssrLoadModule('/src/components/FieldPage.tsx') as typeof import('../src/components/FieldPage.tsx');
    for (const level of ['low', 'middle', 'high'] as const) {
      for (const navigationExposed of [true, false]) {
        const markup = renderToStaticMarkup(createElement(FieldSheet, {
          title: 'A-01', close() {}, restoreTo: null, children: null,
          mapSheet: { identity: 'A-01', level, productRows: 0, onLevel() {} },
          navigation: navigationExposed ? { current: null } : undefined,
        }));
        assert.equal(markup.includes('aria-modal="true"'), level === 'high' && !navigationExposed,
          `${level} stop with ${navigationExposed ? 'exposed' : 'covered'} navigation`);
      }
    }
  } finally {
    await server.close();
  }
});
