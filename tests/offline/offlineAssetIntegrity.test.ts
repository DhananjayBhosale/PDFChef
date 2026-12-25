import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dist = resolve(root, 'dist');
const DEPLOYMENT_CONTROL_URLS = new Set(['/_headers', '/_redirects', '/_routes.json']);
const SITE_ONLY_URLS = new Set(['/og-image.png', '/pdf-chef-logo-exact.png', '/robots.txt', '/sitemap.xml']);
const walk = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  if (entry.name === '.DS_Store') return [];
  const path = resolve(directory, entry.name);
  return entry.isDirectory() ? walk(path) : entry.isFile() ? [path] : [];
});
const urlFor = (path: string) => `/${relative(dist, path).split(sep).join('/')}`;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const cacheVersion = (identity: Array<{ path: string; sha256: string }>) => createHash('sha256')
  .update(JSON.stringify(identity))
  .digest('hex')
  .slice(0, 12);

test('offline cache identity covers each unique sorted URL and its exact bytes', () => {
  const urls = walk(dist)
    .map(urlFor)
    .filter((url) => url !== '/index.html' && url !== '/sw.js')
    .filter((url) => !DEPLOYMENT_CONTROL_URLS.has(url))
    .filter((url) => !SITE_ONLY_URLS.has(url))
    .sort();
  assert.deepEqual(urls, [...new Set(urls)]);
  const identity = [
    { path: '/', sha256: sha256(readFileSync(resolve(dist, 'index.html'))) },
    ...urls.map((path) => ({ path, sha256: sha256(readFileSync(resolve(dist, `.${path}`)) ) })),
  ];
  const expectedVersion = cacheVersion(identity);
  const worker = readFileSync(resolve(dist, 'sw.js'), 'utf8');
  assert.match(worker, new RegExp(`const CACHE_NAME = 'pdf-chef-shell-${expectedVersion}'`));
  const manifest = JSON.parse(worker.match(/const PRECACHE_ASSETS = (\[[^;]*\]);/)?.[1] ?? 'null');
  assert.deepEqual(manifest, urls);
  for (const url of DEPLOYMENT_CONTROL_URLS) assert.equal(manifest.includes(url), false);
});

test('a byte change at a stable cached path changes the cache identity', () => {
  const before = [{ path: '/', sha256: 'a'.repeat(64) }, { path: '/assets/app.js', sha256: 'b'.repeat(64) }];
  const after = [{ path: '/', sha256: 'a'.repeat(64) }, { path: '/assets/app.js', sha256: 'c'.repeat(64) }];
  assert.notEqual(cacheVersion(before), cacheVersion(after));
});

const verifierPasses = (script: string) => {
  const output = execFileSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  assert.match(output, /verification passed/i);
};

test('offline verifier accepts the generated artifacts', () => {
  verifierPasses('scripts/verify-offline-assets.mjs');
});

// android/app/src/main/assets/public is git-ignored and only `npm run android:sync` creates it,
// so a fresh clone has nothing to compare. When it exists it must match dist byte for byte.
const androidPackaged = resolve(root, 'android/app/src/main/assets/public');
test('Android package verifier accepts the synced assets', {
  skip: existsSync(androidPackaged) ? false : 'no Android sync in this checkout (run npm run android:sync)',
}, () => {
  verifierPasses('scripts/verify-android-packaged-assets.mjs');
});
