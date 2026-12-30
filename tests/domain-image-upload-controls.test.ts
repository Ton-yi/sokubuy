import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

let server: ViteDevServer;
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
});
after(() => server.close());

test('immediate-upload HD hints refer to future additions and staged hints refer to the current upload', async () => {
  const { ImageHdToggle } = await server.ssrLoadModule('/src/components/ImageHdToggle.tsx') as typeof import('../src/components/ImageHdToggle.tsx');
  for (const [mode, pressed, title] of [
    ['next', true, '已开启原图：之后新添加的图片将按最高 2400px 保存'],
    ['next', false, '开启后，之后新添加的图片将以原图画质保存，流量更大'],
    [undefined, true, '已开启原图：此次上传将按最高 2400px 保存'],
    [undefined, false, '开启后此次上传将以原图画质保存，流量更大'],
  ] as const) {
    const markup = renderToStaticMarkup(createElement(ImageHdToggle, { scene: 'crisp', mode, pressed, onPressedChange() {} }));
    assert.ok(markup.includes('title="' + title + '"'));
  }
});

test('only a successfully uploaded HD chat attachment displays the corner badge', async () => {
  const { PortalChatPendingThumbnail } = await server.ssrLoadModule('/src/components/CustomerPortalChatPanel.tsx') as
    typeof import('../src/components/CustomerPortalChatPanel.tsx');
  for (const state of ['uploading', 'ready', 'error'] as const) {
    for (const hd of [false, true]) {
      const markup = renderToStaticMarkup(createElement(PortalChatPendingThumbnail,
        { item: { id: '1', previewUrl: 'blob:fixture', name: 'photo', state, hd }, sending: false, onRemove() {} }));
      assert.equal(markup.includes('>HD</span>'), state === 'ready' && hd);
    }
  }
});

test('the map image picker forwards generic and untyped files to content validation', async () => {
  const { default: ImageUpload } = await server.ssrLoadModule('/src/components/ImageUpload.tsx') as typeof import('../src/components/ImageUpload.tsx');
  const received: File[] = [];
  let drop!: (event: { dataTransfer: { types: string[]; files: File[] }; preventDefault(): void }) => void;
  renderToStaticMarkup(createElement(function Picker() {
    const element = ImageUpload({ onFile: file => { received.push(file); } });
    drop = element.props.onDrop;
    return element;
  }));
  const files = ['', 'application/octet-stream', 'image/heic', 'text/plain'].map(type => new File(['fixture'], 'map.heic', { type }));
  for (const file of files) {
    drop({ dataTransfer: { types: ['Files'], files: [file] }, preventDefault() {} });
    await Promise.resolve();
  }
  assert.deepEqual(received, files.slice(0, 3));
});
