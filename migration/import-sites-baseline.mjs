import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = 'https://github.com/Ton-yi/sokubuy.git';
const baseline = 'b7a4c23be6d55445beb542f2ed57f0f3d93aa13f';
const expectedTree = '625a432d1530ee55dade56d464e96859a6fa4226';
const expectedDigest = '21c04f320c9126b03940c0295ae590c6ba1a7979fe8fdf72222ae105e2b5bc4e';
const branch = 'sites-baseline';
const tag = 'sites-baseline-v0.1.106';
const mainRef = 'refs/heads/main';
const branchRef = 'refs/heads/' + branch;
const tagRef = 'refs/tags/' + tag;

const sources = dirname(fileURLToPath(import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'sokubuy-sites-import-'));

function assertEqual(label, actual, expected) {
  if (actual !== expected) throw new Error(label + ': expected ' + expected + ', received ' + actual);
}

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit']
  }).trimEnd();
}

function readBundle() {
  const name = 'stallrun-sites-baseline.bundle';
  if (existsSync(join(sources, name))) return readFileSync(join(sources, name));
  const parts = readdirSync(sources).filter(path => /^stallrun-sites-baseline\.bundle\.part\d{3}$/.test(path)).sort();
  if (!parts.length) throw new Error('The baseline bundle or numbered parts must be next to this script.');
  return Buffer.concat(parts.map((part, index) => {
    assertEqual('Part number', part, name + '.part' + String(index).padStart(3, '0'));
    return readFileSync(join(sources, part));
  }));
}

function remoteRefs() {
  return new Map(git(temp, 'ls-remote', '--refs', repository, mainRef, branchRef, tagRef)
    .split('\n').filter(Boolean).map(line => {
      const [hash, ref] = line.split('\t');
      return [ref, hash];
    }));
}

try {
  const data = readBundle();
  assertEqual('Bundle SHA-256', createHash('sha256').update(data).digest('hex'), expectedDigest);
  const bundlePath = join(temp, 'baseline.bundle');
  writeFileSync(bundlePath, data);
  const local = join(temp, 'unpack.git');
  git(temp, 'init', '--bare', '--quiet', local);
  git(local, 'bundle', 'verify', bundlePath);
  assertEqual('Bundle source ref', git(local, 'bundle', 'list-heads', bundlePath), baseline + ' ' + mainRef);
  git(local, 'fetch', '--quiet', bundlePath, mainRef + ':refs/heads/source');
  assertEqual('Source commit', git(local, 'rev-parse', 'source'), baseline);
  assertEqual('Source tree', git(local, 'rev-parse', 'source^{tree}'), expectedTree);
  const original = remoteRefs();
  if (!original.get(mainRef)) throw new Error('Existing GitHub main could not be verified.');
  for (const ref of [branchRef, tagRef]) {
    if (original.has(ref)) assertEqual(ref, original.get(ref), baseline);
  }
  git(local, 'push', '--atomic', repository, baseline + ':' + branchRef, baseline + ':' + tagRef);
  const published = remoteRefs();
  for (const ref of [branchRef, tagRef]) assertEqual(ref, published.get(ref), baseline);
  assertEqual('Existing GitHub main', published.get(mainRef), original.get(mainRef));

  const checkout = join(temp, 'fresh-checkout');
  git(temp, 'clone', '--quiet', '--single-branch', '--branch', branch, repository, checkout);
  assertEqual('Fresh clone HEAD', git(checkout, 'rev-parse', 'HEAD'), baseline);
  assertEqual('Fresh clone tree', git(checkout, 'rev-parse', 'HEAD^{tree}'), expectedTree);
  assertEqual('Fresh clone history', git(checkout, 'rev-list', '--count', 'HEAD'), '116');
  assertEqual('Tracked file count', git(checkout, 'ls-files', '-z').split('\0').filter(Boolean).length, 747);
  git(checkout, 'fsck', '--strict', '--full');
  assertEqual('Clean checkout', git(checkout, 'status', '--porcelain'), '');
  console.log('Verified baseline, branch, and tag:', baseline);
  console.log('Independent GitHub checkout verified: 747 files, 116 commits, tree', expectedTree);
  console.log('Original GitHub main:', published.get(mainRef));
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
