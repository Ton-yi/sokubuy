#!/usr/bin/env node
/**
 * Reproducible build script for public Comiket 109 (Tokyo Big Sight) map templates.
 * Reads the 8 benchmark bundles from `../sokubuy-map-benchmarks/c109*` (or `--source <dir>`),
 * strips draft suffixes (`（AI初稿）`), normalizes formal names, validates every file against
 * Sokubuy's real map-template parser and raster header checks, and emits:
 *   - `public/downloads/maps/c109/c109-<slug>.map-template-package.json` (with embedded base map)
 *   - `public/downloads/maps/c109/c109-<slug>.map-template.json` (lightweight coordinates only)
 *   - `public/downloads/maps/c109/c109-tokyo-bigsight-all-halls.zip` (all 8 packages + trilingual README.md)
 *   - `public/downloads/maps/c109/manifest.json` (machine-readable catalog metadata)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMapTemplateFile, validateMapTemplateFile } from '../src/domain/map-template-file.ts';
import { inspectCloudRaster, readTemplateImport } from '../src/lib/map-template-package.ts';
import { createZipArchive, readZipArchive } from '../src/lib/zip-container.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function resolveSourceRoot() {
  const idx = process.argv.indexOf('--source');
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  return path.resolve(repoRoot, '..', 'sokubuy-map-benchmarks');
}

const HALL_SPECS = [
  {
    slug: 'east123',
    sourceDir: 'c109-east123',
    cleanName: 'C109 東1・2・3ホール（1・2日目共通）',
    bgFileName: 'c109-east123-floorplan.png',
    days: [1, 2],
    expectedBooths: 4374,
    prefixRange: 'ア–ユ',
    expectedPrefixCount: 37,
  },
  {
    slug: 'east123-day3',
    sourceDir: 'c109-east123-day3',
    cleanName: 'C109 東1・2・3ホール（最終日 · イ列なし）',
    bgFileName: 'c109-east123-day3-floorplan.png',
    days: [3],
    expectedBooths: 4270,
    prefixRange: 'ア–ユ',
    expectedPrefixCount: 36,
  },
  {
    slug: 'east7',
    sourceDir: 'c109-east7',
    cleanName: 'C109 東7ホール（1・2日目共通）',
    bgFileName: 'c109-east7-floorplan.png',
    days: [1, 2],
    expectedBooths: 2002,
    prefixRange: 'A–W',
    expectedPrefixCount: 23,
  },
  {
    slug: 'east7-day3',
    sourceDir: 'c109-east7-day3',
    cleanName: 'C109 東7ホール（最終日 · N/O列なし）',
    bgFileName: 'c109-east7-day3-floorplan.png',
    days: [3],
    expectedBooths: 1930,
    prefixRange: 'A–W',
    expectedPrefixCount: 21,
  },
  {
    slug: 'west12',
    sourceDir: 'c109-west12',
    cleanName: 'C109 西1・2ホール（1・3日目共通）',
    bgFileName: 'c109-west12-floorplan.png',
    days: [1, 3],
    expectedBooths: 2952,
    prefixRange: 'あ–め',
    expectedPrefixCount: 34,
  },
  {
    slug: 'west12-day2',
    sourceDir: 'c109-west12-day2',
    cleanName: 'C109 西1・2ホール（2日目 · き列なし）',
    bgFileName: 'c109-west12-day2-floorplan.png',
    days: [2],
    expectedBooths: 2848,
    prefixRange: 'あ–め',
    expectedPrefixCount: 33,
  },
  {
    slug: 'south12',
    sourceDir: 'c109-south12',
    cleanName: 'C109 南1・2ホール（全日程共通）',
    bgFileName: 'c109-south12-floorplan.png',
    days: [1, 2, 3],
    expectedBooths: 1770,
    prefixRange: 'a–t',
    expectedPrefixCount: 20,
  },
  {
    slug: 'corp',
    sourceDir: 'c109-corp',
    cleanName: 'C109 企業ブース（南3・4＋西3・4ホール · 全日程共通）',
    bgFileName: 'c109-corp-floorplan.png',
    days: [1, 2, 3],
    expectedBooths: 127,
    prefixRange: '企',
    expectedPrefixCount: 1,
  },
];

function stripDraftMarkers(text) {
  return text.replace(/[（(]AI初稿[）)]/gu, '').trim();
}

function buildTrilingualReadme(entries) {
  const rowsZh = entries
    .map(
      (e) =>
        `| \`${e.packageFile}\` | ${e.cleanName} | 第 ${e.days.join(' / ')} 日 | ${e.prefixRange} | ${e.boothCount.toLocaleString('en-US')} |`,
    )
    .join('\n');

  const rowsJa = entries
    .map(
      (e) =>
        `| \`${e.packageFile}\` | ${e.cleanName} | ${e.days.map((d) => `${d}日目`).join('・')} | ${e.prefixRange} | ${e.boothCount.toLocaleString('en-US')} |`,
    )
    .join('\n');

  const rowsEn = entries
    .map(
      (e) =>
        `| \`${e.packageFile}\` | ${e.cleanName} | Day ${e.days.join(', ')} | ${e.prefixRange} | ${e.boothCount.toLocaleString('en-US')} |`,
    )
    .join('\n');

  return `# Comiket 109 (Tokyo Big Sight) Map Template Pack for Sokubuy (ソクバイ)

> Official download hub: https://skby.app/#promo
> Format: \`stallrun.map-template-package.v1\` (with embedded floorplan base map — drag & drop directly into Sokubuy)

---

## 简体中文 · 使用说明与日程对照

### 3 步快速导入ソクバイ
1. 解压本压缩包，获得 8 份含底图的 \`.map-template-package.json\` 文件。
2. 登录 [https://skby.app](https://skby.app) 并进入团队的「地图与模板」工作区，直接将所需展厅的 \`.map-template-package.json\` 拖入导入区（支持一次性逐个导入全部展厅）。
3. 进入 Comiket 109 活动的「活动地图」跨日配图矩阵，按下表将各展厅模板对应套用至 1日目（12/29）、2日目（12/30）与 3日目（12/31）。

### 全 8 厅日程对照表（总计 20,273 摊位格位定义，覆盖全部 3 天）
| 文件名 | 模板名称 | 适用日程 | 字头范围 | 摊位数 |
| --- | --- | --- | --- | ---: |
${rowsZh}

> 提示：若您只需纯坐标轻量化版本（不含底图），可在 https://skby.app/#promo 单独下载各厅 \`.map-template.json\`。

---

## 日本語 · 導入ガイド＆日程別ホール対応表

### ソクバイへの3ステップ導入
1. この ZIP を展開し、背景画像入りの \`.map-template-package.json\`（全8ファイル）を取り出します。
2. [https://skby.app](https://skby.app) にログインし、チームの「マップとテンプレート」へ対象ファイルをドラッグ＆ドロップで読み込みます。
3. Comiket 109 イベントの「イベントマップ」から、下表に合わせて 1日目（12/29）・2日目（12/30）・3日目（12/31）の各ホールへ適用してください。

### 全8テンプレート 日程対応表
| ファイル名 | テンプレート名 | 対象日程 | ブロック範囲 | スペース数 |
| --- | --- | --- | --- | ---: |
${rowsJa}

---

## English · Import Guide & Hall Schedule Matrix

### 3-Step Import into Sokubuy
1. Unzip this archive to extract all 8 floorplan-included \`.map-template-package.json\` files.
2. Sign in at [https://skby.app](https://skby.app), open your team's **Maps & Templates** workspace, and drag & drop the JSON package files directly into the dropzone.
3. Open your Comiket 109 event's **Cross-Day Hall Map Matrix** and assign each template to Day 1 (Dec 29), Day 2 (Dec 30), and Day 3 (Dec 31) using the schedule below.

### All 8 Halls Schedule Matrix
| File | Template Name | Active Days | Prefix Range | Booths |
| --- | --- | --- | --- | ---: |
${rowsEn}
`;
}

async function main() {
  const sourceRoot = resolveSourceRoot();
  const outDir = path.join(repoRoot, 'public', 'downloads', 'maps', 'c109');
  fs.mkdirSync(outDir, { recursive: true });

  const zipEntries = [];
  const manifestEntries = [];
  const utf8Encoder = new TextEncoder();

  for (const spec of HALL_SPECS) {
    const dir = path.join(sourceRoot, spec.sourceDir);
    const srcPkgPath = path.join(dir, '01-ai-draft.map-template-package.json');
    const srcPlainPath = path.join(dir, '01-ai-draft.map-template.json');

    if (!fs.existsSync(srcPkgPath) || !fs.existsSync(srcPlainPath)) {
      throw new Error(`Missing C109 benchmark source files in ${dir}`);
    }

    const pkgDoc = JSON.parse(fs.readFileSync(srcPkgPath, 'utf8'));
    const plainDoc = JSON.parse(fs.readFileSync(srcPlainPath, 'utf8'));

    // Sanitize template names & background names cleanly
    pkgDoc.template.name = stripDraftMarkers(spec.cleanName);
    plainDoc.name = stripDraftMarkers(spec.cleanName);

    if (pkgDoc.template.background) {
      pkgDoc.template.background.name = spec.bgFileName;
    }
    if (plainDoc.background) {
      plainDoc.background.name = spec.bgFileName;
    }

    // Validate plain template against Sokubuy's real domain validator
    const plainText = JSON.stringify(plainDoc) + '\n';
    const validatedPlain = parseMapTemplateFile(plainText);

    // Validate package template + embedded raster header against Sokubuy's real parser
    const pkgText = JSON.stringify(pkgDoc) + '\n';
    if (plainText.includes('AI初稿') || pkgText.includes('AI初稿')) {
      throw new Error(`Residual "AI初稿" found in ${spec.slug}`);
    }

    validateMapTemplateFile(pkgDoc.template);
    const pkgFile = new File([pkgText], `c109-${spec.slug}.map-template-package.json`, {
      type: 'application/json',
    });
    const importedNoImg = await readTemplateImport(pkgFile, false);

    // Validate embedded base64 raster header and dimensions
    if (!pkgDoc.image || typeof pkgDoc.image.base64 !== 'string' || typeof pkgDoc.image.type !== 'string') {
      throw new Error(`Missing embedded raster in ${spec.slug}`);
    }
    const rasterBytes = Buffer.from(pkgDoc.image.base64, 'base64');
    const rasterInfo = await inspectCloudRaster(
      new Blob([rasterBytes], { type: pkgDoc.image.type }),
      spec.bgFileName,
      pkgDoc.image.type,
    );
    if (
      !pkgDoc.template.background ||
      rasterInfo.width !== pkgDoc.template.background.width ||
      rasterInfo.height !== pkgDoc.template.background.height
    ) {
      throw new Error(
        `Raster dimension mismatch for ${spec.slug}: header=${rasterInfo.width}x${rasterInfo.height}, bg=${pkgDoc.template.background?.width}x${pkgDoc.template.background?.height}`,
      );
    }

    const cellCount = validatedPlain.cells.length;
    const boothCount = validatedPlain.cells.reduce((sum, cell) => sum + (cell.split === 'double' ? 2 : 1), 0);
    const prefixes = [...new Set(validatedPlain.cells.map((c) => c.prefix))];

    if (boothCount !== spec.expectedBooths) {
      throw new Error(`Booth count mismatch for ${spec.slug}: got ${boothCount}, expected ${spec.expectedBooths}`);
    }
    if (prefixes.length !== spec.expectedPrefixCount) {
      throw new Error(
        `Prefix count mismatch for ${spec.slug}: got ${prefixes.length}, expected ${spec.expectedPrefixCount}`,
      );
    }
    if (importedNoImg.template.cells.length !== cellCount) {
      throw new Error(`Package vs plain cell count mismatch for ${spec.slug}`);
    }

    const packageFileName = `c109-${spec.slug}.map-template-package.json`;
    const plainFileName = `c109-${spec.slug}.map-template.json`;

    const outPkgPath = path.join(outDir, packageFileName);
    const outPlainPath = path.join(outDir, plainFileName);
    fs.writeFileSync(outPkgPath, pkgText, 'utf8');
    fs.writeFileSync(outPlainPath, plainText, 'utf8');

    const pkgBytes = Buffer.byteLength(pkgText, 'utf8');
    const plainBytes = Buffer.byteLength(plainText, 'utf8');

    zipEntries.push({
      name: packageFileName,
      data: utf8Encoder.encode(pkgText),
      compress: true,
    });

    manifestEntries.push({
      slug: spec.slug,
      cleanName: spec.cleanName,
      days: spec.days,
      prefixRange: spec.prefixRange,
      prefixes,
      cellCount,
      boothCount,
      width: rasterInfo.width,
      height: rasterInfo.height,
      packageFile: packageFileName,
      plainFile: plainFileName,
      packageBytes: pkgBytes,
      plainBytes: plainBytes,
    });

    console.log(
      `[OK] ${spec.slug.padEnd(14)} | cells=${String(cellCount).padStart(4)} | booths=${String(boothCount).padStart(4)} | pkg=${(pkgBytes / 1024).toFixed(0)} KiB | plain=${(plainBytes / 1024).toFixed(0)} KiB`,
    );
  }

  // Add trilingual README.md and write all-halls ZIP
  const readmeText = buildTrilingualReadme(manifestEntries);
  zipEntries.unshift({
    name: 'README.md',
    data: utf8Encoder.encode(readmeText),
    compress: true,
  });

  const zipBytes = await createZipArchive(zipEntries);
  const zipFileName = 'c109-tokyo-bigsight-all-halls.zip';
  const zipPath = path.join(outDir, zipFileName);
  fs.writeFileSync(zipPath, zipBytes);

  // Verify ZIP round-trip with Sokubuy's real ZIP reader
  const readBack = await readZipArchive(zipBytes, {
    maxEntries: 16,
    maxEntryBytes: 5 * 1024 * 1024,
    maxTotalBytes: 20 * 1024 * 1024,
  });
  if (readBack.size !== HALL_SPECS.length + 1 || !readBack.has('README.md')) {
    throw new Error(`ZIP verification failed: unexpected entry count ${readBack.size}`);
  }

  const manifest = {
    schemaVersion: 1,
    event: 'Comiket 109',
    venue: 'Tokyo Big Sight',
    eventDates: ['2026-12-29', '2026-12-30', '2026-12-31'],
    zipFile: zipFileName,
    zipBytes: zipBytes.byteLength,
    halls: manifestEntries,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log(
    `[OK] ${zipFileName} (${(zipBytes.byteLength / (1024 * 1024)).toFixed(2)} MiB, ${readBack.size} entries verified)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
