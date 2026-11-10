import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const siteId = 'appgprj_6ae95b50c78c81918487fd5219f83c93';
const stagingRef = 'muatxhjhpynhkpogkbog';

function readJson(relative) {
  return JSON.parse(readFileSync(join(projectRoot, relative), 'utf8'));
}

export function inspectInputs() {
  const errors = [];
  let manifest;
  let lock;
  try {
    manifest = readJson('package.json');
    lock = readJson('package-lock.json');
    for (const field of ['name', 'version', 'dependencies', 'devDependencies', 'engines']) {
      if (!isDeepStrictEqual(manifest[field], lock.packages?.['']?.[field])) {
        errors.push(`package-lock.json root ${field} does not match package.json.`);
      }
    }
    if (lock.lockfileVersion !== 3) errors.push('Expected the existing package-lock.json v3.');
    if (readJson('.openai/hosting.json').project_id !== siteId) errors.push('Unexpected Sites project identity.');
    const database = readJson('.openai/supabase.json');
    if (database.project_ref !== stagingRef || database.environment !== 'staging') errors.push('Unexpected current staging project identity.');
    const node = process.versions.node.split('.').map(Number);
    if (node[0] < 22 || (node[0] === 22 && node[1] < 13)) errors.push('Node >=22.13.0 is required.');
  } catch (error) {
    errors.push(`Cannot inspect project inputs (${error.code ?? error.name}).`);
  }
  return { manifest, lock, errors };
}

export function inspectInstalledDependencies(manifest, lock) {
  const errors = [];
  for (const [name, expected] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const locked = lock.packages?.[`node_modules/${name}`]?.version;
    if (locked !== expected) {
      errors.push(`The locked direct dependency ${name} does not match its exact declared version.`);
      continue;
    }
    try {
      if (readJson(`node_modules/${name}/package.json`).version !== locked) errors.push(`Installed ${name} does not match package-lock.json.`);
    } catch {
      errors.push(`Installed ${name} is missing or unreadable.`);
    }
  }
  for (const binary of ['vite', 'tsc']) {
    if (!existsSync(join(projectRoot, 'node_modules', '.bin', binary))) errors.push(`Installed ${binary} executable is missing.`);
  }
  // Direct checks alone do not detect a missing transitive dependency.
  try {
    const installed = readJson('node_modules/.package-lock.json');
    for (const [path, entry] of Object.entries(lock.packages ?? {})) {
      if (!path || entry.optional || entry.os || entry.cpu) continue;
      if (installed.packages?.[path]?.version !== entry.version || !existsSync(join(projectRoot, path))) errors.push(`Installed dependency tree differs at ${path}.`);
    }
  } catch {
    errors.push('The installed dependency lock is missing; perform a locked install.');
  }
  return errors;
}

export function npmInvocation(args) {
  const executable = process.env.npm_execpath;
  return executable && existsSync(executable)
    ? [process.execPath, [executable, ...args]]
    : [process.platform === 'win32' ? 'npm.cmd' : 'npm', args];
}

function main() {
  const inputs = inspectInputs();
  const errors = [...inputs.errors];
  const [npmCommand, npmArgs] = npmInvocation(['--version']);
  const npm = spawnSync(npmCommand, npmArgs, { cwd: projectRoot, encoding: 'utf8' });
  if (npm.status !== 0) errors.push('npm is unavailable.');
  console.log(`Node ${process.versions.node}; npm ${npm.status === 0 ? npm.stdout.trim() : 'unavailable'}.`);
  const preferred = readFileSync(join(projectRoot, '.nvmrc'), 'utf8').trim();
  if (process.versions.node.split('.')[0] !== preferred) console.log(`NOTE: this repository recommends Node ${preferred} (.nvmrc).`);
  if (inputs.manifest && inputs.lock && !inputs.errors.length) {
    errors.push(...inspectInstalledDependencies(inputs.manifest, inputs.lock));
    if (!errors.length) {
      // Reuse Vite's precedence and the application's parser, without emitting keys.
      const source = `import { loadEnv } from 'vite';
        import { parseCloudConfig } from './src/lib/cloud-config.ts';
        const config = parseCloudConfig(loadEnv('staging', process.cwd(), 'VITE_'));
        console.log(JSON.stringify({status:config.status,environment:config.environment,
          projectRef:config.status==='configured'?config.projectRef:null}));`;
      const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', source], { cwd: projectRoot, encoding: 'utf8' });
      try {
        const config = JSON.parse(result.stdout.trim());
        if (result.status !== 0 || config.status !== 'configured' || config.environment !== 'staging' || config.projectRef !== stagingRef) errors.push('The effective staging public configuration is invalid or points to a different project.');
      } catch {
        errors.push('Cannot validate effective public configuration; no configuration values were printed.');
      }
    }
  }
  const git = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' });
  if (git.status !== 0) errors.push('Git history is unavailable; restore the original repository before publishing.');
  else {
    console.log(`Source HEAD ${git.stdout.trim()}.`);
    const status = spawnSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' });
    if (status.status !== 0) errors.push('Cannot inspect the Git working tree.');
    else if (status.stdout.trim()) console.log('NOTE: the working tree contains changes; retain and review them before refreshing source.');
  }
  for (const error of errors) console.error(`FAIL: ${error}`);
  if (errors.length) {
    console.error('Run dev:setup after resolving input/identity errors. No database or deployment was changed.');
    process.exitCode = 1;
  } else {
    console.log('OK: project identity, lockfile, installed dependencies and public configuration.');
    console.log('Local inspection only: hosted Git, Auth, database, Storage and deployment readiness have not been tested.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
