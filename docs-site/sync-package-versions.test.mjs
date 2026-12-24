import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyExample } from './verify-package-example.mjs';
import { discover, verifiedUpdate } from './sync-package-versions.mjs';

const current = { data: '1.2.9', eval: '0.1.0', suite: '0.3.0' };
const next = { data: '1.2.10', eval: '0.1.0', suite: '1.0.0' };
const repos = { data: 'fundlix-data', eval: 'fundlix-eval', suite: 'fundlix-suite' };
function registry(alter = () => {}, http = 200, alterSuite = () => {}) {
  return async (url, init) => {
    const key = Object.keys(next).find((k) => url === 'https://registry.npmjs.org/' + encodeURIComponent('@fundlix/' + k) + '/latest');
    assert.ok(key && init.redirect === 'error' && init.signal instanceof AbortSignal);
    const version = next[key];
    const pkg = { name: '@fundlix/' + key, version,
      repository: { url: 'git+https://github.com/hpoenixf/' + repos[key] + '.git' },
      dist: { tarball: 'https://registry.npmjs.org/@fundlix/' + key + '/-/' + key + '-' + version + '.tgz',
        integrity: 'sha512-' + Buffer.alloc(64).toString('base64') } };
    if (key === 'data') alter(pkg);
    if (key === 'suite') alterSuite(pkg);
    return Response.json(pkg, { status: http });
  };
}

test('the official stable npm releases are the only source of install pins; no change is idempotent', async () => {
  assert.deepEqual(await discover(current, registry()), next);
  assert.deepEqual(await discover(next, registry()), next);
});

test('the renamed Suite keeps the verified historical repo identity but new releases use the canonical repo', async () => {
  const legacy = registry(undefined, 200, (pkg) => {
    pkg.repository.url = 'git+https://github.com/hpoenixf/agent-engineering-suite.git';
  });
  assert.deepEqual(await discover(next, legacy), next);
  await assert.rejects(discover(current, legacy), /repository identity/);
  await assert.rejects(discover(next, registry(undefined, 200, (pkg) => {
    pkg.repository.url = 'https://github.com/someone/fundlix-suite';
  })), /repository identity/);
  assert.deepEqual(await discover(current, registry()), next);
});

test('one bad component rejects the whole snapshot without accepting a candidate, downgrade or unrelated package', async () => {
  for (const alter of [
    (p) => { p.name = '@other/data'; }, (p) => { p.version = '1.2.12-rc.1'; },
    (p) => { p.version = '1.2.8'; }, (p) => { p.repository.url = 'https://github.com/someone/fundlix-data'; },
    (p) => { p.dist.tarball = 'https://example.org/pkg.tgz'; }, (p) => { p.dist.integrity = ''; }
  ]) await assert.rejects(discover(current, registry(alter)));
  await assert.rejects(discover(current, registry(undefined, 503)), /HTTP 503/);
  await assert.rejects(discover(current, async () => { throw Error('network unavailable'); }), /network unavailable/);
  assert.deepEqual(current, { data: '1.2.9', eval: '0.1.0', suite: '0.3.0' });
});

test('write rehearsal requires every changed example; identical pins never reinstall', async () => {
  const executed = [];
  const check = async (key, pkg) => executed.push([key, pkg.version]);
  assert.deepEqual(await verifiedUpdate(current, registry(), check), next);
  assert.deepEqual(executed, [['data', '1.2.10'], ['suite', '1.0.0']]);
  assert.deepEqual(await verifiedUpdate(next, registry(), () => assert.fail('unchanged rerun')), next);
  await assert.rejects(verifiedUpdate(current, registry(), async (key) => {
    if (key === 'suite') throw Error('installed but the documented demo is incompatible');
  }), /demo is incompatible/);
  assert.deepEqual(current, { data: '1.2.9', eval: '0.1.0', suite: '0.3.0' });
});

test('missing release, late event and a latest tag that moves during cold verification never publish stale pins', async () => {
  await assert.rejects(verifiedUpdate(current, registry(undefined, 404), () => assert.fail('unexpected installation')), /404/);
  let moved = false;
  const read = (...args) => registry((p) => {
    if (moved) { p.version = '1.2.11'; p.dist.tarball = p.dist.tarball.replace('1.2.10', '1.2.11'); }
  })(...args);
  await assert.rejects(verifiedUpdate(current, read, () => { moved = true; }), /latest changed/);
  const latest = { ...next, data: '1.2.11' };
  assert.deepEqual(await verifiedUpdate(next, read, (key, pkg) => {
    assert.equal(key, 'data'); assert.equal(pkg.version, '1.2.11');
  }), latest);
});

test('a published tarball that installs but has a broken demo cannot replace the last working pins', async () => {
  const dir = mkdtempSync(resolve('.fundlix-site-fixture-'));
  try {
    const name = '@fundlix/suite';
    const pkg = { name, version: '1.0.0', bin: { 'agent-engineering-suite': 'example.cjs' } };
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
    writeFileSync(join(dir, 'example.cjs'), '#!/usr/bin/env node\nconsole.log(JSON.stringify({structuralOnly:false, semanticQuality:"verified", issues:[]}));\n');
    const env = { HOME: dir, PATH: process.env.PATH, npm_config_cache: join(dir, 'cache') };
    const packed = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--json'], {
      cwd: dir, env, timeout: 15000, encoding: 'utf8'
    }))[0];
    const bytes = readFileSync(join(dir, packed.filename));
    const read = async (url, init) => {
      if (url.includes('/-/')) return new Response(bytes);
      const r = await registry()(url, init);
      const record = await r.json();
      if (record.name === name) record.dist.integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
      return Response.json(record);
    };
    await assert.rejects(verifiedUpdate({ ...next, suite: current.suite }, read, verifyExample), /false !== true/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
