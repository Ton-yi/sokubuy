import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('FieldDetailHeader renders interactive locate buttons for both structured and plain titles without disturbing circle link', () => {
  const headerTsx = read('src/components/FieldDetailHeader.tsx');
  const sheetCss = read('src/components/field-detail-sheet.css');

  assert.match(headerTsx, /onLocateBooth\?:\s*\(\)\s*=>\s*void/);
  assert.match(headerTsx, /<button type="button" data-no-swipe className="field-detail-title-code"/);
  assert.match(headerTsx, /<button type="button" data-no-swipe className="field-detail-title-locate"/);
  assert.match(headerTsx, /className="field-detail-circle-link"/);

  assert.match(sheetCss, /button\.field-detail-title-code\s*\{[\s\S]*min-height:\s*0;[\s\S]*border:\s*0;/);
  assert.match(sheetCss, /\.field-detail-title-locate\s*\{[\s\S]*min-height:\s*0;[\s\S]*border:\s*0;/);
});

test('quantity button removes dotted underline while preserving price dotted underline', () => {
  const sectionsCss = read('src/components/field-booth-detail-sections.css');

  assert.match(sectionsCss, /\.booth-detail-products \.booth-product-value\s*\{[\s\S]*text-decoration:\s*underline dotted;/);
  assert.match(
    sectionsCss,
    /\.booth-detail-products \.booth-product-quantity \.booth-product-value,\s*\.booth-detail-products \.booth-product-stepper \.booth-product-value\s*\{[\s\S]*text-decoration:\s*none;/,
  );
});

test('locate button CSS enforces touch-action none, tactile joystick/zoom offsets, and map overscroll lock', () => {
  const mapCss = read('src/components/field-map-viewport.css');
  const mapTsx = read('src/components/FieldMapViewport.tsx');
  const settingsTsx = read('src/components/FieldSettingsMapSubpages.tsx');

  assert.match(mapCss, /\.field-map-camera,\s*\.field-map-camera-surface\s*\{[\s\S]*overscroll-behavior:\s*none;[\s\S]*overscroll-behavior-y:\s*none;/);
  assert.match(mapCss, /\.field-map-locate-button\s*\{[\s\S]*touch-action:\s*none;/);
  assert.match(mapCss, /--locate-joy-x/);
  assert.match(mapCss, /--locate-joy-y/);
  assert.match(mapCss, /data-locate-drag='joystick'/);
  assert.match(mapCss, /data-locate-drag='zoom'/);
  assert.match(mapCss, /data-locate-overview='true'/);

  assert.match(mapTsx, /locateDragMode\?: FieldMapLocateDragMode/);
  assert.match(mapTsx, /focusReadableRevision\?: number/);
  assert.match(mapTsx, /routeStopAlreadyOpen\?: boolean/);
  assert.match(mapTsx, /setPointerCapture/);
  assert.match(mapTsx, /suppressReleaseClick/);

  assert.match(settingsTsx, /FIELD_MAP_LOCATE_DRAG_MODES/);
  assert.match(settingsTsx, /map\.locateDragMode === defaults\.locateDragMode/);
  assert.match(settingsTsx, /locateDragMode:\s*defaults\.locateDragMode/);
});

test('LiveFieldPage enforces strict mobile vertical viewport lock and overscroll containment across tabs and sheets', () => {
  const pageCss = read('src/components/live-field-page.css');
  const sheetCss = read('src/components/field-detail-sheet.css');
  const pageTsx = read('src/components/LiveFieldPage.tsx');

  assert.match(pageCss, /html\.field-document-lock\s*\{[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior-y:\s*none;/);
  assert.match(pageCss, /body\.field-document-lock\s*\{[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior-y:\s*none;/);
  assert.match(pageCss, /\.live-field-page\s*\{[\s\S]*height:\s*var\(--live-field-viewport,\s*100dvh\);[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior-y:\s*none;/);
  assert.match(pageCss, /\.live-field-workspace\s*\{[\s\S]*min-height:\s*0;[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior-y:\s*none;/);
  assert.match(pageCss, /\.live-field-map-panel\s*\{[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior-y:\s*none;/);
  assert.match(pageCss, /\.live-field-page \.field-backdrop\s*\{[\s\S]*box-sizing:\s*border-box;[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior-y:\s*none;/);
  assert.match(sheetCss, /\.field-page \.field-backdrop\[data-map-preview\]\s*\{[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior-y:\s*none;/);

  assert.match(pageTsx, /locateDragMode=\{preferences\.map\.locateDragMode\}/);
  assert.match(pageTsx, /routeStopAlreadyOpen=\{routeStopAlreadyOpen\}/);
  assert.match(pageTsx, /onLocateBooth:\s*canLocateOnMap \? \(\) => locateDetailBooth\(anchor\) : undefined/);
});

test('FieldMapViewport cancels delayed locate taps on route navigation, zoom, focus, and outside pointer events', () => {
  const mapTsx = read('src/components/FieldMapViewport.tsx');

  assert.match(mapTsx, /const cancelPendingLocateTap = useCallback\(/);
  assert.match(mapTsx, /runLocateSingleClickRef\.current\(button\)/);
  assert.match(mapTsx, /onClick=\{\(\) => \{ cancelPendingLocateTap\(\); actions\.current\.onMapInteraction\?\.\(\); routeNav\.onPrev\(\); \}\}/);
  assert.match(mapTsx, /onClick=\{\(\) => \{ cancelPendingLocateTap\(\); actions\.current\.onMapInteraction\?\.\(\); routeNav\.onNext\(\); \}\}/);
  assert.match(mapTsx, /function stepZoom[\s\S]*?cancelPendingLocateTap\(\);/);
  assert.match(mapTsx, /focusReadableRevision === layout\.focusRevision/);
  // Must cancel on stable primitive routeStopKey / hasRouteLocate, NOT inline callback identity
  assert.match(mapTsx, /const hasRouteLocate = Boolean\(onLocateCurrentRouteStop\);/);
  assert.doesNotMatch(mapTsx, /\[active,\s*map\.id,\s*focusCode,\s*focusRevision,\s*resetRevision,\s*routeStopAlreadyOpen,\s*onLocateCurrentRouteStop/);
});

test('LiveFieldPage promotes stacked detail sheet, clears section autofocus flags, and scopes readable zoom to focusRevision', () => {
  const pageTsx = read('src/components/LiveFieldPage.tsx');

  // Stacked detail promotion & stripping showDeferral / focusComments / focusCommentId / showCommentFailure
  assert.match(pageTsx, /const activeDetail = \[\.\.\.stack\]\.reverse\(\)\.find\(entry => isDetailSheet\(entry\.sheet\)\)/);
  assert.match(pageTsx, /showDeferral:\s*undefined,\s*focusCommentId:\s*undefined,\s*showCommentFailure:\s*undefined/);
  assert.match(pageTsx, /showDeferral:\s*undefined,\s*focusComments:\s*undefined/);

  // Readable zoom strictly scoped to the triggering focus revision
  assert.match(pageTsx, /readableRevision:\s*readable \? nextRevision : 0/);
  assert.match(pageTsx, /mapFocus\.readableRevision === mapFocus\.revision/);
});
