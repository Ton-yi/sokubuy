import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import {
  clearWorkspaceCursorIfMatches,
  collectMapValidationIssues,
  describeMapExitDialog,
  evaluateMapEditorExit,
  PENDING_CELL_EDIT_ISSUE,
  pruneUnsavedDraftFromCollections,
  pruneUnsavedDrafts,
} from '../src/lib/map-editor-exit.ts';

function validFile(overrides: Partial<MapTemplateFile> = {}): MapTemplateFile {
  return {
    format: MAP_TEMPLATE_FILE_FORMAT,
    name: '東１２３摊位模板',
    numbering: { format: 'hyphenated', numberWidth: 2 },
    cells: [
      { id: 'c1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.05, y: 0.05, width: 0.1, height: 0.1 } },
      { id: 'c2', prefix: 'A', number: 2, split: 'double', splitDirection: 'vertical', geometry: { x: 0.2, y: 0.05, width: 0.1, height: 0.1 } },
    ],
    ...overrides,
  };
}

test('evaluateMapEditorExit allows immediate exit only for clean saved drafts and blocks only during busy/syncing', () => {
  const cleanSaved = { id: 'draft-1', revision: 2, file: validFile(), dirty: false };

  assert.deepEqual(evaluateMapEditorExit({ edit: cleanSaved, busy: true, syncing: false, editingCell: false }), { action: 'blocked-busy' });
  assert.deepEqual(evaluateMapEditorExit({ edit: cleanSaved, busy: false, syncing: true, editingCell: false }), { action: 'blocked-busy' });
  assert.deepEqual(evaluateMapEditorExit({ edit: null, busy: false, syncing: false, editingCell: false }), { action: 'close-immediately' });
  assert.deepEqual(evaluateMapEditorExit({ edit: cleanSaved, busy: false, syncing: false, editingCell: false }), { action: 'close-immediately' });
});

test('evaluateMapEditorExit routes saved dirty, pending cell edit, invalid, and localOnly drafts to discard-changes confirmation', () => {
  const dirtySaved = evaluateMapEditorExit({
    edit: { id: 'draft-1', revision: 3, file: validFile(), dirty: true },
    busy: false, syncing: false, editingCell: false,
  });
  assert.equal(dirtySaved.action, 'confirm');
  assert.equal(dirtySaved.cleanupMode, 'discard-changes');
  assert.equal(dirtySaved.hasUnsavedChanges, true);
  assert.equal(dirtySaved.hasValidationIssues, false);
  assert.deepEqual(dirtySaved.issues, []);

  const cellEditOnly = evaluateMapEditorExit({
    edit: { id: 'draft-1', revision: 3, file: validFile(), dirty: false },
    busy: false, syncing: false, editingCell: true,
  });
  assert.equal(cellEditOnly.action, 'confirm');
  assert.equal(cellEditOnly.cleanupMode, 'discard-changes');
  assert.equal(cellEditOnly.hasPendingCellEdit, true);
  assert.deepEqual(cellEditOnly.issues, [PENDING_CELL_EDIT_ISSUE]);

  const invalidSaved = evaluateMapEditorExit({
    edit: {
      id: 'draft-1',
      revision: 3,
      dirty: true,
      file: validFile({
        name: '   ',
        cells: [
          { id: 'c1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
          { id: 'c2', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.15, y: 0.15, width: 0.2, height: 0.2 } },
        ],
      }),
    },
    busy: false, syncing: false, editingCell: true, fileValidationError: '模板名称须为 1 至 200 字，不能包含控制字符。',
  });
  assert.equal(invalidSaved.action, 'confirm');
  assert.equal(invalidSaved.cleanupMode, 'discard-changes');
  assert.equal(invalidSaved.hasValidationIssues, true);
  assert.ok(invalidSaved.issues.some(item => item.includes('模板名称不能为空')));
  assert.ok(invalidSaved.issues.some(item => item.includes('重复摊位号') && item.includes('A-01')));
  assert.ok(invalidSaved.issues.some(item => item.includes('重叠的摊位格子')));
  assert.ok(invalidSaved.issues.includes(PENDING_CELL_EDIT_ISSUE));

  const localOnlySaved = evaluateMapEditorExit({
    edit: { id: 'draft-legacy', revision: 1, file: validFile(), dirty: false, localOnly: true },
    busy: false, syncing: false, editingCell: false,
  });
  assert.equal(localOnlySaved.action, 'confirm');
  assert.equal(localOnlySaved.cleanupMode, 'discard-changes');
  assert.equal(localOnlySaved.isUnsyncedLocalDraft, true);
  assert.equal(localOnlySaved.isUnsavedFirstRevision, false);
});

test('evaluateMapEditorExit routes any revision === 0 draft to delete-unsaved-draft confirmation', () => {
  for (const dirty of [false, true]) {
    const decision = evaluateMapEditorExit({
      edit: { id: 'draft-new', revision: 0, file: validFile(), dirty },
      busy: false, syncing: false, editingCell: false,
    });
    assert.equal(decision.action, 'confirm');
    assert.equal(decision.cleanupMode, 'delete-unsaved-draft');
    assert.equal(decision.isUnsavedFirstRevision, true);
    const copy = describeMapExitDialog(decision);
    assert.equal(copy.confirmLabel, '清除草稿并退出');
    assert.match(copy.description, /本次更改将不会保存/);
    assert.match(copy.description, /直接清除/);
  }

  const invalidNew = evaluateMapEditorExit({
    edit: {
      id: 'draft-new-bad',
      revision: 0,
      dirty: true,
      file: validFile({
        cells: [
          { id: 'c1', prefix: 'A#1', number: -2, split: 'double', geometry: { x: 0.9, y: 0.9, width: 0.3, height: 0.3 } },
        ],
      }),
    },
    busy: false, syncing: false, editingCell: false,
  });
  assert.equal(invalidNew.action, 'confirm');
  assert.equal(invalidNew.cleanupMode, 'delete-unsaved-draft');
  assert.equal(invalidNew.hasValidationIssues, true);
  assert.ok(invalidNew.issues.some(item => item.includes('无效摊位前缀')));
  assert.ok(invalidNew.issues.some(item => item.includes('无效摊位数字编号')));
  assert.ok(invalidNew.issues.some(item => item.includes('无效的摊位分割')));
  assert.ok(invalidNew.issues.some(item => item.includes('超出画布范围')));
});

test('collectMapValidationIssues gathers multiple schema problems, increment-mode duplicates, groups, and fallback error', () => {
  assert.deepEqual(collectMapValidationIssues(validFile(), false), []);
  assert.deepEqual(collectMapValidationIssues(validFile(), true), [PENDING_CELL_EDIT_ISSUE]);

  const incrementCollision = validFile({
    numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'increment' },
    cells: [
      { id: 'c1', prefix: 'A', number: 1, split: 'double', splitDirection: 'vertical', geometry: { x: 0.05, y: 0.05, width: 0.1, height: 0.1 } },
      { id: 'c2', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.2, y: 0.05, width: 0.1, height: 0.1 } },
    ],
  });
  const incIssues = collectMapValidationIssues(incrementCollision, false);
  assert.ok(incIssues.some(item => item.includes('重复摊位号') && item.includes('A-02')));

  const multiBroken = validFile({
    name: '',
    numbering: { format: 'hyphenated', numberWidth: 0 },
    cells: [
      { id: 'dup', prefix: '', number: 1, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
      { id: 'dup', prefix: 'B', number: 2, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
    ],
    groups: [
      { id: 'g1', name: ' ', cellIds: ['dup'] },
      { id: 'g2', name: '西列', cellIds: ['dup', 'missing-cell'] },
    ],
  });
  const brokenIssues = collectMapValidationIssues(multiBroken, true);
  assert.ok(brokenIssues.some(item => item.includes('模板名称不能为空')));
  assert.ok(brokenIssues.some(item => item.includes('编号补零位数')));
  assert.ok(brokenIssues.some(item => item.includes('摊位前缀不能为空')));
  assert.ok(brokenIssues.some(item => item.includes('重叠的摊位格子')));
  assert.ok(brokenIssues.some(item => item.includes('重复的格子 ID')));
  assert.ok(brokenIssues.some(item => item.includes('名称或 ID 无效的摊位组合')));
  assert.ok(brokenIssues.some(item => item.includes('指向无效格子的摊位组合')));
  assert.ok(brokenIssues.includes(PENDING_CELL_EDIT_ISSUE));

  const unknownKeyFile = { ...validFile(), unexpectedExtraField: true } as unknown as MapTemplateFile;
  const fallbackIssues = collectMapValidationIssues(unknownKeyFile, false);
  assert.ok(fallbackIssues.some(item => item.includes('未识别字段')));

  const explicitFallback = collectMapValidationIssues(null, false, '自定义校验错误');
  assert.deepEqual(explicitFallback, ['自定义校验错误']);

  // Large overlapping maps stay bounded in both memory and time (no O(N^2) string allocation).
  const manyOverlapping = validFile({
    cells: Array.from({ length: 250 }, (_, idx) => ({
      id: `ov-${idx}`,
      prefix: 'A',
      number: idx + 1,
      split: 'single' as const,
      geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    })),
  });
  const manyIssues = collectMapValidationIssues(manyOverlapping, false);
  assert.ok(manyIssues.some(item => item.includes('存在重叠的摊位格子') && item.includes('等超过 100 处')));
});

test('cleanup helpers prune only revision === 0 matching drafts and clear matching sessionStorage cursors safely', () => {
  const rows = [
    { id: 'new-1', revision: 0 },
    { id: 'saved-1', revision: 2 },
    { id: 'other-new', revision: 0 },
  ];
  assert.deepEqual(pruneUnsavedDrafts(rows, 'new-1'), [
    { id: 'saved-1', revision: 2 },
    { id: 'other-new', revision: 0 },
  ]);
  assert.deepEqual(pruneUnsavedDrafts(rows, 'saved-1'), rows, 'never prunes saved revisions');

  assert.equal(pruneUnsavedDraftFromCollections(null, 'new-1'), null);
  assert.deepEqual(
    pruneUnsavedDraftFromCollections({
      template: [{ id: 'new-1', revision: 0 }, { id: 'saved-1', revision: 1 }],
      activity: [{ id: 'new-1', revision: 0 }, { id: 'act-1', revision: 2 }],
    }, 'new-1'),
    {
      template: [{ id: 'saved-1', revision: 1 }],
      activity: [{ id: 'act-1', revision: 2 }],
    },
  );

  const backing = new Map<string, string>([['cursor', 'template:new-1']]);
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    removeItem: (key: string) => { backing.delete(key); },
  };
  assert.equal(clearWorkspaceCursorIfMatches(storage, 'cursor', 'other-id'), false);
  assert.equal(backing.get('cursor'), 'template:new-1');
  assert.equal(clearWorkspaceCursorIfMatches(storage, 'cursor', 'new-1'), true);
  assert.equal(backing.has('cursor'), false);

  backing.set('cursor', 'activity:act-0');
  assert.equal(clearWorkspaceCursorIfMatches(storage, 'cursor', 'act-0'), true);
  assert.equal(backing.has('cursor'), false);

  const throwingStorage = {
    getItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
  };
  assert.equal(clearWorkspaceCursorIfMatches(throwingStorage, 'cursor', 'new-1'), false);
});

test('MapExitConfirmDialog and MapWorkspaceShell SSR rendering and source regression guards', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: MapExitConfirmDialog } = await server.ssrLoadModule('/src/components/MapExitConfirmDialog.tsx') as typeof import('../src/components/MapExitConfirmDialog.tsx');
    const { default: MapWorkspaceShell } = await server.ssrLoadModule('/src/components/MapWorkspaceShell.tsx') as typeof import('../src/components/MapWorkspaceShell.tsx');

    // 1. Saved revision with multiple validation errors renders alertdialog + issue list + discard CTA.
    const invalidSavedDecision = evaluateMapEditorExit({
      edit: {
        id: 'saved-1',
        revision: 4,
        dirty: true,
        file: validFile({
          cells: [
            { id: 'c1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
            { id: 'c2', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.15, y: 0.15, width: 0.2, height: 0.2 } },
          ],
        }),
      },
      busy: false, syncing: false, editingCell: true,
    });
    assert.equal(invalidSavedDecision.action, 'confirm');
    const invalidSavedHtml = renderToStaticMarkup(createElement(MapExitConfirmDialog, {
      templateName: '東１２３',
      decision: invalidSavedDecision,
      onCancel() {},
      onConfirm() {},
    }));
    assert.match(invalidSavedHtml, /role="alertdialog"/);
    assert.match(invalidSavedHtml, /aria-modal="true"/);
    assert.match(invalidSavedHtml, /aria-labelledby="/);
    assert.match(invalidSavedHtml, /data-cleanup="discard-changes"/);
    assert.match(invalidSavedHtml, /class="map-exit-dialog-issues"[^>]*data-severity="error"/);
    assert.match(invalidSavedHtml, /存在重复摊位号：A-01/);
    assert.match(invalidSavedHtml, /存在重叠的摊位格子/);
    assert.match(invalidSavedHtml, /当前有正在编辑但尚未确认的摊位格子/);
    assert.match(invalidSavedHtml, /本次更改将不会保存/);
    assert.match(invalidSavedHtml, />继续编辑</);
    assert.match(invalidSavedHtml, />放弃更改并退出</);

    // 2. Unsaved first revision (revision === 0) with blank name renders clear-draft CTA and fallback label.
    const unsavedNewDecision = evaluateMapEditorExit({
      edit: { id: 'new-1', revision: 0, dirty: true, file: validFile({ name: '  ' }) },
      busy: false, syncing: false, editingCell: false,
    });
    assert.equal(unsavedNewDecision.action, 'confirm');
    const unsavedNewHtml = renderToStaticMarkup(createElement(MapExitConfirmDialog, {
      templateName: '  ',
      decision: unsavedNewDecision,
      onCancel() {},
      onConfirm() {},
    }));
    assert.match(unsavedNewHtml, /data-cleanup="delete-unsaved-draft"/);
    assert.match(unsavedNewHtml, /未命名模板/);
    assert.match(unsavedNewHtml, /未保存首版/);
    assert.match(unsavedNewHtml, /无法保存/);
    assert.match(unsavedNewHtml, /模板名称不能为空/);
    assert.match(unsavedNewHtml, />清除草稿并退出</);

    // 3. Valid dirty saved draft omits issue callout section while keeping explicit confirm dialog.
    const cleanDirtyDecision = evaluateMapEditorExit({
      edit: { id: 'saved-2', revision: 2, dirty: true, file: validFile() },
      busy: false, syncing: false, editingCell: false,
    });
    assert.equal(cleanDirtyDecision.action, 'confirm');
    const cleanDirtyHtml = renderToStaticMarkup(createElement(MapExitConfirmDialog, {
      templateName: '西展厅',
      decision: cleanDirtyDecision,
      onCancel() {},
      onConfirm() {},
    }));
    assert.doesNotMatch(cleanDirtyHtml, /class="map-exit-dialog-issues"/);
    assert.match(cleanDirtyHtml, /未保存更改/);
    assert.match(cleanDirtyHtml, />放弃更改并退出</);

    // 4. MapWorkspaceShell keeps top-bar exit & main-menu return enabled while navigationLocked=true & busy=false.
    const lockedNotBusyHtml = renderToStaticMarkup(createElement(MapWorkspaceShell, {
      title: '東１２３',
      templates: [{ id: 't1', name: '模板 1' }],
      navigationLocked: true,
      busy: false,
      mainMenuOpen: true,
      onSwitchTemplate() {},
      onRenameTemplate() {},
      onUploadBackground() {},
      onCreateBlank() {},
      onClose() {},
      onSave() {},
      onDiscard() {},
      discardLabel: '清除未保存草稿',
      children: createElement('div', null, 'canvas'),
    }));
    const topExitMatch = lockedNotBusyHtml.match(/<button[^>]*class="[^"]*map-ws-exit[^"]*"[^>]*>/);
    assert.ok(topExitMatch, 'top-bar direct exit button should render');
    assert.doesNotMatch(topExitMatch[0], /\bdisabled\b/, 'top-bar exit button must remain enabled when navigationLocked=true and busy=false');
    assert.doesNotMatch(lockedNotBusyHtml, /<button[^>]*disabled[^>]*>[^<]*<svg[^>]*>[\s\S]*?<\/svg>\s*返回地图管理<\/button>/);
    assert.doesNotMatch(lockedNotBusyHtml, /请先保存或取消当前更改，再返回地图管理。/);
    assert.match(lockedNotBusyHtml, /可确认放弃更改并退出/);
    assert.match(lockedNotBusyHtml, /aria-label="编辑器更多操作"/);
    const shellSource = readFileSync(new URL('../src/components/MapWorkspaceShell.tsx', import.meta.url), 'utf8');
    assert.match(shellSource, /id:\s*'discard'[\s\S]*?resolvedDiscardLabel/);

    // 5. MapWorkspaceShell disables top-bar exit when busy=true.
    const busyHtml = renderToStaticMarkup(createElement(MapWorkspaceShell, {
      title: '東１２３',
      templates: [],
      navigationLocked: true,
      busy: true,
      onSwitchTemplate() {},
      onRenameTemplate() {},
      onUploadBackground() {},
      onCreateBlank() {},
      onClose() {},
      onSave() {},
      children: createElement('div', null, 'canvas'),
    }));
    const busyExitMatch = busyHtml.match(/<button[^>]*class="[^"]*map-ws-exit[^"]*"[^>]*>/);
    assert.ok(busyExitMatch, 'top-bar direct exit button should render while busy');
    assert.match(busyExitMatch[0], /\bdisabled\b/, 'top-bar exit button must be disabled during network busy/syncing');
  } finally {
    await server.close();
  }

  // 6. Source regression guards across owned files.
  const workbenchSource = readFileSync(new URL('../src/components/MapDraftWorkbench.tsx', import.meta.url), 'utf8');
  assert.match(workbenchSource, /onEditLockChange\?\.\(locked\)/, 'preserve EnvironmentPage outer lock contract');
  assert.match(workbenchSource, /onClose=\{requestWorkspaceExit\}/, 'wire MapWorkspaceShell onClose to safe exit handler');
  assert.doesNotMatch(workbenchSource, /onClose=\{\(\) => \{ if \(!locked\) onWorkspaceChange\(false\); \}\}/, 'remove old deadlocking close guard');
  assert.match(workbenchSource, /removeLocalMapDraft\(currentScope,\s*exitingEdit\.id\)/, 'clean up residual IndexedDB draft for unsaved revision 0');
  assert.match(workbenchSource, /pruneUnsavedDraftFromCollections/, 'prune revision 0 draft from in-memory drafts');
  assert.match(workbenchSource, /clearWorkspaceCursorIfMatches/, 'clear sessionStorage cursor for deleted unsaved draft');
  assert.match(workbenchSource, /<MapExitConfirmDialog/, 'mount MapExitConfirmDialog in workbench overlays');

  const shellSource = readFileSync(new URL('../src/components/MapWorkspaceShell.tsx', import.meta.url), 'utf8');
  assert.match(shellSource, /const closeDisabled = busy;/);
  assert.doesNotMatch(shellSource, /请先保存或取消当前更改，再返回地图管理。/);

  const shellCss = readFileSync(new URL('../src/components/map-workspace-shell.css', import.meta.url), 'utf8');
  assert.match(shellCss, /\.map-exit-dialog/);
  assert.match(shellCss, /\.map-ws-exit\b/);

  const workbenchCss = readFileSync(new URL('../src/components/map-draft-workbench.css', import.meta.url), 'utf8');
  assert.match(workbenchCss, /\.map-exit-dialog-actions > button[\s\S]*?min-height:\s*4[0-9]px/);
  const exitCssSegment = workbenchCss.slice(workbenchCss.indexOf('.map-exit-dialog'));
  assert.doesNotMatch(exitCssSegment, /#[0-9a-fA-F]{3,8}\b/, 'exit dialog CSS must use semantic --ui-* tokens without hardcoded hex colors');
});
