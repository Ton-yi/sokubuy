const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const preview = 'https://sokubuy-preview.bbeday.cc/';
const scriptURL = new URL('sw.js', preview).href;
const timeout = 30_000;

async function checkWorker(page) {
  await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated',
    undefined, { timeout });
  const state = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration(location.href);
    return {
      secure: window.isSecureContext,
      scope: reg?.scope,
      active: reg?.active?.state,
      activeURL: reg?.active?.scriptURL,
      controllerURL: navigator.serviceWorker.controller?.scriptURL,
    };
  });
  assert.deepEqual(state, { secure: true, scope: preview, active: 'activated', activeURL: scriptURL, controllerURL: scriptURL });
}

async function checkManifest(page) {
  const manifestURL = await page.locator('link[rel="manifest"]').getAttribute('href');
  assert.equal(new URL(manifestURL, preview).href, new URL('manifest.webmanifest', preview).href);
  const manifest = await page.evaluate(async url => {
    const response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new Error('Manifest response ' + response.status);
    return response.json();
  }, manifestURL);
  assert.equal(new URL(manifest.scope, preview).href, preview);
  assert.equal(new URL(manifest.start_url, preview).href, preview);
  assert.equal(manifest.display, 'standalone');
  for (const size of ['192x192', '512x512']) {
    const icon = manifest.icons.find(entry => entry.sizes.split(' ').includes(size));
    assert.ok(icon, 'Manifest must include icon ' + size);
    assert.equal(new URL(icon.src, preview).origin, new URL(preview).origin);
  }
}

async function run() {
  const browser = await chromium.launch();
  try {
    // An empty browser context has its own cache, Service Worker registrations and account storage.
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    const login = page.getByRole('heading', { name: '登录 StallRun', exact: true });
    await page.goto(preview, { waitUntil: 'domcontentloaded' });
    await login.waitFor();
    assert.equal(page.url(), preview);
    await checkWorker(page);
    await checkManifest(page);
    console.log('PASS: online page, manifest, active registration and controlled client.');

    const online = await page.reload({ waitUntil: 'domcontentloaded' });
    assert.ok(online?.ok() && online.fromServiceWorker(), 'Online reload must pass through the active worker');
    await login.waitFor();
    await checkWorker(page);
    console.log('PASS: controlled online reload.');

    await context.setOffline(true);
    const offline = await page.reload({ waitUntil: 'domcontentloaded' });
    assert.ok(offline?.ok() && offline.fromServiceWorker(), 'Offline navigation must receive a worker response');
    assert.equal(offline.headers()['cache-control'], 'no-store');
    await page.getByRole('heading', { name: '暂时连不上网络', exact: true }).waitFor();
    await page.getByRole('button', { name: '重试', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    console.log('PASS: offline navigation displayed the application fallback and Retry control.');

    // The fallback listens for the online event and reloads the original URL itself.
    await context.setOffline(false);
    await login.waitFor();
    assert.equal(page.url(), preview);
    await checkWorker(page);
    console.log('PASS: restored network automatically returned to the online login page.');

    const update = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const prior = registration.active;
      await registration.update();
      return {
        sameWorker: registration.active === prior,
        active: registration.active?.state,
        installing: registration.installing?.state ?? null,
        waiting: registration.waiting?.state ?? null,
      };
    });
    assert.deepEqual(update, { sameWorker: true, active: 'activated', installing: null, waiting: null });
    console.log('PASS: same-version update check completed with the original activated worker.');
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
