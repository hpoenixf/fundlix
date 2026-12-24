import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createSkillCatalog } from '../src/skills/catalog.mts';
async function root() {
  await mkdir('test-output', { recursive: true });
  return mkdtemp(resolve('test-output/skill-'));
}
const text =
  '---\nname: method\ndescription: A synthetic method.\n---\n\nRead both versions; do not execute scripts.\n';
test('2.1 catalog exposes metadata only; explicit read returns exact snapshot/hash', async () => {
  const r = await root();
  await mkdir(join(r, 'method'));
  await writeFile(join(r, 'method/SKILL.md'), text);
  const catalog = await createSkillCatalog({ root: r });
  assert.deepEqual(catalog.list(), [
    { id: 'method', name: 'method', description: 'A synthetic method.' }
  ]);
  assert.equal(catalog.list()[0].text, undefined);
  const loaded = await catalog.read('method');
  assert.equal(loaded.text, text);
  assert.equal(loaded.sha256, createHash('sha256').update(text).digest('hex'));
});
test('2.1 explicit resource read stays inside selected skill', async () => {
  const r = await root();
  await mkdir(join(r, 'method'));
  await writeFile(join(r, 'method/SKILL.md'), text);
  await writeFile(join(r, 'method/check.txt'), 'original checklist');
  const catalog = await createSkillCatalog({ root: r });
  assert.equal((await catalog.resource('method', 'check.txt')).text, 'original checklist');
  for (const path of ['../secret', '/etc/passwd', 'sub/../../secret', 'a\\b'])
    await assert.rejects(catalog.resource('method', path));
  await assert.rejects(catalog.read('missing'));
});
test('2.1 symlink resources and oversized bodies are refused', async () => {
  const r = await root();
  await mkdir(join(r, 'method'));
  await writeFile(join(r, 'method/SKILL.md'), text);
  await writeFile(join(r, 'secret.txt'), 'outside skill');
  await symlink(join(r, 'secret.txt'), join(r, 'method/link.txt'));
  const catalog = await createSkillCatalog({ root: r, maxBytes: 128 });
  await assert.rejects(catalog.resource('method', 'link.txt'), /path|symlink/i);
  await writeFile(join(r, 'method/big.txt'), 'x'.repeat(129));
  await assert.rejects(catalog.resource('method', 'big.txt'), /large|limit/i);
});
test('2.1 malformed metadata and duplicate names cannot enter catalog', async () => {
  const r = await root();
  await mkdir(join(r, 'a'));
  await writeFile(join(r, 'a/SKILL.md'), '---\nname: x\nscript: run\n---\nbody');
  await assert.rejects(createSkillCatalog({ root: r }), /metadata|frontmatter/i);
  await writeFile(join(r, 'a/SKILL.md'), text);
  await mkdir(join(r, 'b'));
  await writeFile(join(r, 'b/SKILL.md'), text);
  await assert.rejects(createSkillCatalog({ root: r }), /duplicate/i);
});

test('local skill, timeline and fixture MCP readers work without the execution host', async () => {
  const r = await root();
  await mkdir(join(r, 'method'));
  await writeFile(join(r, 'method/SKILL.md'), text);
  await writeFile(join(r, 'method/check.txt'), 'original checklist');
  await writeFile(
    join(r, 'run.jsonl'),
    JSON.stringify({ type: 'run_started', runId: 'run-1', sequence: 1 }) + '\n'
  );
  const program = String.raw`
    import assert from 'node:assert/strict';
    import { createHash } from 'node:crypto';
    import { readFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { registerHooks } from 'node:module';
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        if (/\/src\/(tools\/host|runtime\/driver|composition\/runtime|child\/execution)\.mts$/.test(resolved.url))
          throw new Error('Execution host unavailable: ' + resolved.url);
        return resolved;
      }
    });
    try {
      await assert.rejects(import('./src/tools/host.mts'), /Execution host unavailable/);
      const directory = process.argv[1];
      const { createSkillCatalog } = await import('./src/skills/catalog.mts');
      const catalog = await createSkillCatalog({ root: directory });
      const skill = await catalog.read('method');
      const original = await readFile(join(directory, 'method/SKILL.md'), 'utf8');
      assert.equal(skill.text, original);
      assert.equal(skill.sha256, createHash('sha256').update(original).digest('hex'));
      assert.equal((await catalog.resource('method', 'check.txt')).text, 'original checklist');
      await assert.rejects(catalog.resource('method', '../run.jsonl'));
      const { readTimeline } = await import('./src/runtime/observe.mts');
      assert.deepEqual(await readTimeline(directory), {
        schemaVersion: 'readonly-metadata@1', replayable: false,
        entries: [{ type: 'run_started', runId: 'run-1', sequence: 1 }]
      });
      const { connectFixtureMcp } = await import('./src/mcp/session.mts');
      const session = await connectFixtureMcp();
      try {
        const source = await session.call('read_page', { documentId: 'atlas-b', page: 1 },
          { modelCallId: 'cold-reader' });
        assert.equal(source.version, 'B-2026-02');
        assert.match(source.text, /300 rows/);
        assert.equal(source.mcp.modelCallId, 'cold-reader');
      } finally {
        assert.equal((await session.close()).closed, true);
      }
    } finally {
      hooks.deregister();
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', program, r], {
    encoding: 'utf8',
    timeout: 15000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
