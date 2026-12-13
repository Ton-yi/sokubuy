import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { inspectInputs, inspectInstalledDependencies, npmInvocation, projectRoot } from './dev-doctor.mjs';

function run(command, args) {
  const result = spawnSync(command, args, { cwd: projectRoot, stdio: 'inherit' });
  if (result.error) throw new Error(`Cannot start ${command}: ${result.error.code ?? result.error.name}.`);
  if (result.status !== 0) throw new Error(`Command failed (${result.signal ?? result.status}): ${command}.`);
}

try {
  const inputs = inspectInputs();
  if (inputs.errors.length) throw new Error(inputs.errors.join('\n'));
  const dependencies = inspectInstalledDependencies(inputs.manifest, inputs.lock);
  if (dependencies.length) {
    console.log('Installing dependencies from package-lock.json with npm ci.');
    const [command, args] = npmInvocation(['ci']);
    run(command, args);
  } else console.log('The installed dependency tree matches the lockfile; skipping installation.');
  run(process.execPath, [join(projectRoot, 'scripts/dev-doctor.mjs')]);
  for (const script of ['check', 'build:bundle']) {
    const [command, args] = npmInvocation(['run', script]);
    run(command, args);
  }
  console.log('Development setup and local verification complete. No hosted migration, source push or deployment was performed.');
} catch (error) {
  console.error(`Setup stopped: ${error.message}`);
  process.exitCode = 1;
}
