import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const bins = { data: 'fundlix-data', eval: 'fundlix-eval', suite: 'agent-engineering-suite' };

// Run only the documented first example; do not pass service keys, npm credentials or the user's HOME.
export async function verifyExample(key, pkg, request = fetch) {
  assert.ok(Object.hasOwn(bins, key) && pkg.name === '@fundlix/' + key);
  const dir = mkdtempSync(resolve('.fundlix-site-cold-'));
  try {
    const res = await request(pkg.dist.tarball, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    assert.equal(res.status, 200, pkg.name + ': tarball unavailable');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), pkg.dist.integrity, pkg.name + ': tarball integrity mismatch');
    writeFileSync(join(dir, 'package.tgz'), bytes);
    writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
    writeFileSync(join(dir, 'user.npmrc'), '');
    writeFileSync(join(dir, 'global.npmrc'), '');
    const env = { PATH: process.env.PATH, HOME: dir, LANG: 'C' };
    const installEnv = { ...env, npm_config_userconfig: join(dir, 'user.npmrc'), npm_config_globalconfig: join(dir, 'global.npmrc') };
    execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', join(dir, 'cache'), './package.tgz'], {
      cwd: dir, env: installEnv, timeout: 45000, stdio: 'pipe'
    });
    const root = realpathSync(join(dir, 'node_modules', pkg.name));
    const installed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(installed.name, pkg.name);
    assert.equal(installed.version, pkg.version);
    const bin = realpathSync(join(dir, 'node_modules', '.bin', bins[key]));
    assert.ok(bin.startsWith(root + sep), 'Unexpected CLI path');
    const args = key === 'suite' ? ['demo'] : [];
    const output = execFileSync(process.execPath, [bin, ...args], {
      cwd: dir, env, timeout: 12000, maxBuffer: 1024 * 1024, encoding: 'utf8'
    });
    if (key === 'data') {
      const r = JSON.parse(output);
      assert.equal(r.status, 'available');
      assert.equal(r.observation.value, '1.2345');
    } else if (key === 'eval') {
      assert.match(output, /Synthetic offline example\. No model was called\./);
      assert.match(output, /# Fundlix Eval result/);
      assert.match(output, /Cases: 6\b/);
    } else {
      const r = JSON.parse(output);
      assert.equal(r.structuralOnly, true);
      assert.equal(r.semanticQuality, 'unverified');
      assert.deepEqual(r.issues, []);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
