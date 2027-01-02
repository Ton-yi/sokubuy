import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectRoot } from './dev-doctor.mjs';
import { FULL_SNAPSHOT_ENV } from './pglite-snapshot.mjs';

const serial = process.argv.includes('--serial');
const tscEntry = join(projectRoot, 'node_modules', 'typescript', 'bin', 'tsc');
// These suites have named CI jobs below. Keep npm test's full glob unchanged.
const standaloneSuites = new Set([
  'domain-wave-j1-acceptance.test.ts', 'domain-booth-info-url.test.ts', 'domain-comiket-30k-frontend-perf.test.ts',
]);
const domainTestFiles = readdirSync(join(projectRoot, 'tests'))
  .filter(file => file.startsWith('domain') && file.endsWith('.test.ts') && !standaloneSuites.has(file))
  .sort()
  .map(file => join('tests', file));

function parseThreadBudget() {
  if (serial) return 1;
  const raw = Number.parseInt(process.env.SOKUBUY_CHECK_CONCURRENCY ?? '', 10);
  if (Number.isFinite(raw) && raw >= 1) return raw;
  return Math.max(2, Math.min(availableParallelism(), 6));
}

const threadBudget = parseThreadBudget();
const fieldIntegrationWorkers = serial ? 0 : (threadBudget >= 6 ? 2 : 1);
const testConcurrency = serial ? 1 : (threadBudget >= 6 ? 3 : 2);

// Weighted thread-budget schedule so total active CPU threads never oversubscribe
// a 4-vCPU CI runner. Timing-sensitive `check-large-map-performance-db` runs with
// reserved CPU headroom (weight 2) after `typecheck` and `test` have launched.
const CHECKS = [
  { name: 'test:field:integration', args: ['scripts/check-field-integration.mjs'], needsSnapshot: false, weight: Math.min(threadBudget, 1 + fieldIntegrationWorkers) },
  { name: 'typecheck', args: [tscEntry, '--noEmit'], needsSnapshot: false, weight: 1 },
  { name: 'test', args: ['--experimental-strip-types', '--test', `--test-concurrency=${testConcurrency}`, ...domainTestFiles], needsSnapshot: true, weight: Math.min(threadBudget, testConcurrency) },
  { name: 'check-large-map-performance-db', args: ['scripts/check-large-map-performance-db.mjs'], needsSnapshot: false, weight: Math.min(threadBudget, 2) },
  // Wave J1.2c executes database/verify-wave-j1-booth-match.sql on an isolated snapshot.
  { name: 'check-wave-j1-booth-match', args: ['--experimental-strip-types', '--test', 'tests/domain-wave-j1-acceptance.test.ts'], needsSnapshot: true, weight: 1 },
  { name: 'check-tweet-ai-autofill', args: ['--experimental-strip-types', 'scripts/check-tweet-ai-autofill.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'check-booth-info-url', args: ['scripts/check-booth-info-url.mjs'], needsSnapshot: false, weight: 1 },
  // check-event-maps also calls check-map-groups-upgrade.mjs with its pre-upgrade database.
  { name: 'test:event-maps', args: ['--experimental-strip-types', 'scripts/check-event-maps.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'check-conflict-pt409', args: ['scripts/check-conflict-pt409.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:access', args: ['scripts/check-access-passphrases.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'check-activity-hall-delete', args: ['scripts/check-activity-hall-delete.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:schema', args: ['scripts/check-schema.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'check-v050-closing-db', args: ['scripts/check-v050-closing-db.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-event-url-and-dual-banner', args: ['scripts/check-v060-event-url-and-dual-banner.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-activity-folders', args: ['scripts/check-v060-activity-folders.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-personal-event-notes', args: ['scripts/check-v060-personal-event-notes.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-c109-load-relief', args: ['scripts/check-v060-c109-load-relief.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-wave5-deferral-mutex', args: ['scripts/check-v060-wave5-deferral-mutex.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-wave6-map-lifecycle', args: ['scripts/check-v060-wave6-map-lifecycle.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-wave7-sql', args: ['scripts/check-v060-wave7-sql.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-wave8-sql', args: ['scripts/check-v060-wave8-sql.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-wave10-sql', args: ['scripts/check-v060-wave10-sql.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v090-wave1-deferrals-and-separator', args: ['scripts/check-v090-wave1-deferrals-and-separator.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v090-wave2-flexible-deferrals', args: ['scripts/check-v090-wave2-flexible-deferrals.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-v060-team-customer-assets', args: ['scripts/check-v060-team-customer-assets.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-field-route-collinear-style', args: ['scripts/check-field-route-collinear-style.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-map-marketplace', args: ['scripts/check-map-marketplace.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-ai-event-search-keywords', args: ['scripts/check-ai-event-search-keywords.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'check-ai-copilot', args: ['scripts/check-ai-copilot.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'test:platform-super-admin', args: ['scripts/check-platform-super-admin.mjs'], needsSnapshot: true, weight: 1 },
  { name: 'test:members', args: ['scripts/check-members.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:field:notifications', args: ['scripts/check-field-notifications.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:field:chat', args: ['scripts/check-field-chat.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:team-maps', args: ['scripts/check-team-map-assets.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:demand-import', args: ['--experimental-strip-types', 'scripts/check-demand-import.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:optional-price-upgrade', args: ['scripts/check-optional-price-upgrade.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:workspace', args: ['scripts/check-workspace.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:bootstrap', args: ['scripts/check-bootstrap.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:map-presets', args: ['scripts/check-map-draw-presets.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:account-profile', args: ['scripts/check-account-profile.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:field:operations', args: ['scripts/check-field-operations.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:field:presence', args: ['scripts/check-field-presence.mjs'], needsSnapshot: false, weight: 1 },
  { name: 'test:field:deferrals', args: ['scripts/check-field-deferrals.mjs'], needsSnapshot: false, weight: 1 },
  // Run the two 30k fixtures separately so CPU-heavy test workers cannot skew their wall-clock budgets.
  { name: 'check-comiket-30k-frontend-perf', args: ['--experimental-strip-types', '--test', 'tests/domain-comiket-30k-frontend-perf.test.ts'], needsSnapshot: false, weight: threadBudget },
  { name: 'check-portal-intake-scope', args: ['scripts/check-portal-intake-scope.mjs'], needsSnapshot: true, weight: threadBudget },
];

const activeChildren = new Set();

function runNode(name, args, env) {
  return new Promise(resolve => {
    const started = performance.now();
    const child = spawn(process.execPath, args, {
      cwd: projectRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildren.add(child);
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.on('data', chunk => chunks.push(chunk));
    child.on('error', error => {
      activeChildren.delete(child);
      resolve({
        name,
        code: 1,
        durationMs: performance.now() - started,
        output: `Failed to start ${name}: ${error.message}\n`,
      });
    });
    child.on('close', (code, signal) => {
      activeChildren.delete(child);
      resolve({
        name,
        code: code ?? (signal ? 1 : 0),
        signal,
        durationMs: performance.now() - started,
        output: Buffer.concat(chunks).toString('utf8'),
      });
    });
  });
}

async function main() {
  const totalStart = performance.now();
  const tempDir = mkdtempSync(join(tmpdir(), 'sokubuy-pglite-'));
  const snapshotPath = join(tempDir, 'full-migrated.tar');

  let cleaned = false;
  function cleanupTempDir() {
    if (cleaned) return;
    cleaned = true;
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup on interruption/exit.
    }
  }

  let interrupted = false;
  function handleSignal(signal) {
    if (interrupted) return;
    interrupted = true;
    for (const child of activeChildren) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already-exited children.
      }
    }
    cleanupTempDir();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  }
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
  process.on('exit', cleanupTempDir);

  console.log(`Running ${CHECKS.length} verification checks (${serial ? 'serial' : `parallel budget=${threadBudget}`})...`);

  let snapshotReady = false;
  let snapshotError = null;
  const results = [];
  const remaining = [...CHECKS];
  let active = 0;
  let usedThreads = 0;

  try {
    // Build the immutable full-migration PGlite snapshot while respecting the thread budget.
    active++;
    usedThreads++;
    const snapshotTask = runNode('pglite-snapshot', ['scripts/pglite-snapshot.mjs', snapshotPath], { ...process.env })
      .then(result => {
        active--;
        usedThreads--;
        results.push(result);
        if (result.code === 0) {
          snapshotReady = true;
          console.log(`  PASS ${result.name} (${(result.durationMs / 1000).toFixed(1)}s)`);
        } else {
          snapshotError = result;
          console.error(`  FAIL ${result.name} (${(result.durationMs / 1000).toFixed(1)}s)`);
        }
      });

    if (serial) {
      await snapshotTask;
    }

    await new Promise(resolveAll => {
      function nextRunnableIndex() {
        for (let i = 0; i < remaining.length; i++) {
          const task = remaining[i];
          if (task.needsSnapshot && !snapshotReady) continue;
          if (usedThreads + task.weight <= threadBudget) return i;
        }
        return -1;
      }

      function dispatch() {
        if (interrupted) {
          resolveAll();
          return;
        }
        if (snapshotError) {
          // Drop snapshot-dependent tasks if snapshot creation failed; let active tasks finish cleanly.
          for (let i = remaining.length - 1; i >= 0; i--) {
            if (remaining[i].needsSnapshot) remaining.splice(i, 1);
          }
        }
        while (usedThreads < threadBudget) {
          const idx = nextRunnableIndex();
          if (idx === -1) break;
          const [task] = remaining.splice(idx, 1);
          active++;
          usedThreads += task.weight;
          const env = { ...process.env };
          if (task.needsSnapshot && snapshotReady) env[FULL_SNAPSHOT_ENV] = snapshotPath;
          if (serial) env.SOKUBUY_FIELD_INTEGRATION_SERIAL = '1';
          else env.SOKUBUY_FIELD_INTEGRATION_WORKERS = String(fieldIntegrationWorkers);
          runNode(task.name, task.args, env).then(result => {
            active--;
            usedThreads -= task.weight;
            results.push(result);
            const sec = (result.durationMs / 1000).toFixed(1);
            if (result.code === 0) console.log(`  PASS ${result.name} (${sec}s)`);
            else console.error(`  FAIL ${result.name} (${sec}s)`);
            dispatch();
          });
        }
        if (active === 0 && (remaining.length === 0 || (snapshotError && remaining.every(t => t.needsSnapshot)))) {
          resolveAll();
        }
      }

      snapshotTask.finally(() => dispatch());
      dispatch();
    });

    await snapshotTask;
  } finally {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    cleanupTempDir();
  }

  const failures = results.filter(result => result.code !== 0);
  const totalSec = ((performance.now() - totalStart) / 1000).toFixed(1);

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed in ${totalSec}s:\n`);
    for (const failure of failures) {
      console.error(`=== FAIL: ${failure.name} (exit ${failure.code}${failure.signal ? `, signal ${failure.signal}` : ''}) ===`);
      if (failure.output.trim()) console.error(failure.output.trimEnd());
      console.error('');
    }
    process.exitCode = 1;
    return;
  }

  const slowest = [...results]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 5)
    .map(r => `${r.name} ${(r.durationMs / 1000).toFixed(1)}s`)
    .join(', ');
  console.log(`All ${CHECKS.length} checks passed in ${totalSec}s (slowest: ${slowest}).`);
}

await main();
