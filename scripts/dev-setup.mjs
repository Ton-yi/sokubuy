import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { inspectInputs, inspectInstalledDependencies, npmInvocation, projectRoot } from './dev-doctor.mjs';

function run(command, args) {
  const result = spawnSync(command, args, { cwd: projectRoot, stdio: 'inherit' });
  if (result.error) throw new Error(`Cannot start ${command}: ${result.error.code ?? result.error.name}.`);
  if (result.status !== 0) throw new Error(`Command failed (${result.signal ?? result.status}): ${command}.`);
}

function sitesInstaller(explicit) {
  if (explicit) {
    if (!isAbsolute(explicit) || !existsSync(explicit)) throw new Error('The supplied Sites install helper must be an existing absolute path.');
    return explicit;
  }
  const roots = new Set([process.env.CODEX_HOME, join(homedir(), '.codex')].filter(Boolean));
  const candidates = new Set();
  // Do not guess which installed plugin version is current when ambiguous.
  for (const root of roots) {
    const directory = join(root, 'plugins/cache/openai-curated-remote/sites');
    if (!existsSync(directory)) continue;
    for (const version of readdirSync(directory, { withFileTypes: true })) {
      if (!version.isDirectory()) continue;
      const helper = join(directory, version.name, 'scripts/install-dependencies.mjs');
      if (existsSync(helper)) candidates.add(helper);
    }
  }
  if (candidates.size > 1) throw new Error('Multiple Sites helper versions are installed. Pass --sites-helper using the current Sites instructions.');
  return [...candidates][0] ?? null;
}

try {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--sites-helper')) throw new Error('Usage: node scripts/dev-setup.mjs [--sites-helper /absolute/current/install-dependencies.mjs]');
  const inputs = inspectInputs();
  if (inputs.errors.length) throw new Error(inputs.errors.join('\n'));
  const dependencies = inspectInstalledDependencies(inputs.manifest, inputs.lock);
  if (dependencies.length) {
    console.log('Preparing dependencies from the existing lockfile.');
    if (process.env.SITES_MANAGED_LINUX_CONTAINER === '1') {
      const helper = sitesInstaller(args[1] ?? process.env.STALLRUN_SITES_INSTALL_HELPER);
      if (!helper) throw new Error('The current Sites install helper is unavailable in this managed environment. Pass --sites-helper using the current Sites instructions.');
      run(process.execPath, [helper]);
    } else {
      console.log('Using npm ci in this portable environment.');
      const [command, args] = npmInvocation(['ci']);
      run(command, args);
    }
  } else console.log('The installed dependency tree matches the lockfile; skipping installation.');
  run(process.execPath, [join(projectRoot, 'scripts/dev-doctor.mjs')]);
  for (const script of ['check', 'build']) {
    const [command, args] = npmInvocation(['run', script]);
    run(command, args);
  }
  console.log('Development setup and local verification complete. No hosted migration, source push or deployment was performed.');
} catch (error) {
  console.error(`Setup stopped: ${error.message}`);
  process.exitCode = 1;
}
