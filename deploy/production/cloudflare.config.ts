import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'sokubuy',
    compatibilityDate: '2026-11-19',
    workersDev: false,
    previewUrls: false,
    assets: {
      notFoundHandling: 'single-page-application',
    },
  },
});
