/** Standalone Stage 8C verification for booth info URL parsing, demand aliases, and field gesture bindings. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const testFile = fileURLToPath(new URL('../tests/domain-booth-info-url.test.ts', import.meta.url));
execFileSync(process.execPath, ['--experimental-strip-types', '--test', testFile], { stdio: 'inherit' });
console.log('ok: booth-info-url');
