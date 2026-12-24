import assert from 'node:assert/strict';
import { verifyExample } from './verify-package-example.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repos = { data: 'fundlix-data', eval: 'fundlix-eval', suite: 'fundlix-suite' };
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const snapshot = new URL('./package-versions.json', import.meta.url);

function parts(version) {
  assert.equal(typeof version, 'string');
  assert.match(version, stable, 'Expected a stable npm version, not a candidate or range');
  return version.split('.').map(BigInt);
}

async function records(current, request) {
  assert.deepEqual(Object.keys(current).sort(), Object.keys(repos).sort());
  return Object.fromEntries(await Promise.all(Object.entries(repos).map(async ([key, repo]) => {
    const name = '@fundlix/' + key;
    const response = await request('https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest', {
      redirect: 'error', signal: AbortSignal.timeout(12000), headers: { accept: 'application/json' }
    });
    assert.equal(response.status, 200, name + ': npm HTTP ' + response.status);
    const pkg = await response.json();
    assert.equal(pkg.name, name);
    const release = parts(pkg.version);
    const before = parts(current[key]);
    const diff = release.map((n, i) => n - before[i]).find((n) => n !== 0n) ?? 0n;
    assert.ok(diff >= 0n, name + ': unexpected downgrade; review the npm tag before changing the snapshot');
    const origin = pkg.repository?.url?.replace(/^git\+/, '').replace(/\.git$/, '');
    // A renamed repository does not rewrite already published npm metadata.
    // Only the existing verified Suite pin may retain its historical publisher URL.
    const historicalSuite = key === 'suite' && pkg.version === current[key] &&
      origin === 'https://github.com/hpoenixf/agent-engineering-suite';
    assert.ok(origin === 'https://github.com/hpoenixf/' + repo || historicalSuite, name + ': unexpected repository identity');
    assert.equal(pkg.dist?.tarball, 'https://registry.npmjs.org/' + name + '/-/' + key + '-' + pkg.version + '.tgz');
    assert.match(pkg.dist?.integrity ?? '', /^sha512-[A-Za-z0-9+/]{86}==$/);
    return [key, { name, version: pkg.version, dist: { tarball: pkg.dist.tarball, integrity: pkg.dist.integrity } }];
  })));
}

const versions = (all) => Object.fromEntries(Object.entries(all).map(([key, pkg]) => [key, pkg.version]));

export async function discover(current, request = fetch) {
  return versions(await records(current, request));
}

// Do not trust a release-event version. Re-read the registry before and after cold validation.
export async function verifiedUpdate(current, request = fetch, runExample = verifyExample) {
  const before = await records(current, request);
  const changed = Object.keys(before).filter((key) => before[key].version !== current[key]);
  for (const key of changed) await runExample(key, before[key], request);
  if (changed.length) assert.deepEqual(await records(current, request), before, 'npm latest changed while testing; retry from the current snapshot');
  return versions(before);
}

export async function sync(mode) {
  assert.ok(mode === '--check' || mode === '--write', 'Usage: node docs-site/sync-package-versions.mjs --check | --write');
  const current = JSON.parse(readFileSync(snapshot, 'utf8'));
  const next = mode === '--write' ? await verifiedUpdate(current) : await discover(current);
  const changed = Object.keys(next).filter((k) => next[k] !== current[k]);
  if (!changed.length) { console.log('All three package pins match npm latest.'); return; }
  const summary = changed.map((k) => k + ': ' + current[k] + ' -> ' + next[k]).join(', ');
  if (mode === '--check') throw Error('Published package drift: ' + summary);
  writeFileSync(snapshot, JSON.stringify(next, null, 2) + '\n');
  execFileSync(process.execPath, [fileURLToPath(new URL('./build.mjs', import.meta.url))], { stdio: 'inherit' });
  console.log(summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await sync(process.argv[2]);
