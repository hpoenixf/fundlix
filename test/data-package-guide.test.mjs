import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const guide = readFileSync('docs/fund-data.md', 'utf8');
const name = '@fundlix/data';

test('the standalone example pins one released SDK and links matching versioned documentation', () => {
  const matches = [
    ...guide.matchAll(/^npm install --save-exact @fundlix\/data@(\d+\.\d+\.\d+) /gm)
  ];
  assert.equal(matches.length, 1);
  const version = matches[0][1];
  assert.ok(guide.includes('/blob/v' + version + '/API.md'));
  assert.ok(guide.includes('/releases/tag/v' + version));
  assert.ok(guide.includes('本文示例已验收'));
  assert.ok(guide.includes('validated standalone example'));
});

test('the host guide follows the manifest and lockfile, not the standalone example version', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const pkg = lock.packages['node_modules/' + name];
  const version = manifest.optionalDependencies[name];
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.packages[''].optionalDependencies[name], version);
  assert.equal(pkg.version, version);
  assert.equal(pkg.resolved, 'https://registry.npmjs.org/@fundlix/data/-/data-' + version + '.tgz');
  assert.match(pkg.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  const intro = guide.split('## 从空目录试用')[0];
  assert.ok(intro.includes('npm ci'));
  assert.ok(intro.includes('清单和锁文件固定版本'));
  assert.ok(intro.includes('exact version of @fundlix/data in the host manifest and lockfile'));
  assert.doesNotMatch(intro, /@fundlix\/data[ @]\d+\.\d+\.\d+/);
  assert.ok(guide.includes('node scripts/acceptance/data-package.mjs'));
  assert.ok(guide.indexOf('npm run data\n') < guide.indexOf('npm ci --omit=optional'));
});
