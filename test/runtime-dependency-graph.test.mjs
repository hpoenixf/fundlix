import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { isAgentBoundary } from './helpers/agent-product-boundary.mjs';
import {
  additions,
  collectDependencies,
  edgeKey,
  formatPath,
  inspectDependencies,
  readSourceTree
} from './helpers/runtime-dependency-graph.mjs';

const repository = new URL('../', import.meta.url);
const entry = 'src/agent/cli.mjs';
const terminal = (path) => path === 'node:sqlite';
const denied = isAgentBoundary;
const modes = (graph, options = { entry, denied }) => [
  inspectDependencies(graph, { ...options, includeDynamic: false }),
  inspectDependencies(graph, { ...options, includeDynamic: true })
];
const tupleKeys = (records) => [...records.keys()].map((key) => JSON.parse(key));

function retired(records, baseline) {
  return baseline.filter((tuple) => !records.has(JSON.stringify(tuple)));
}

test('runtime dependency graph only retires reviewed cycles and Agent boundary paths', async (t) => {
  const files = new Map();
  for (const directory of ['src', 'packages'])
    for (const [name, text] of await readSourceTree(repository, directory)) files.set(name, text);
  assert.ok(files.has(entry), 'Check the actual pure Agent CLI, not an empty dependency graph');
  const graph = collectDependencies(files, { terminal });
  const baseline = JSON.parse(
    await readFile(new URL('./fixtures/runtime-dependency-baseline.json', import.meta.url), 'utf8')
  );
  const [staticGraph, fullGraph] = modes(graph);
  const issues = [];
  function check(label, actual, allowed, explain) {
    for (const record of additions(actual, allowed)) issues.push(label + ': ' + explain(record));
    for (const tuple of retired(actual, allowed))
      issues.push('Retire the unused ' + label + ' exception: ' + JSON.stringify(tuple));
  }
  check('static cycle', staticGraph.cyclicEdges, baseline.staticCycleEdges, (edge) =>
    formatPath(staticGraph.cycleWitness(edge))
  );
  check(
    'cycle with lazy edges',
    fullGraph.cyclicEdges,
    [...baseline.staticCycleEdges, ...baseline.lazyOnlyCycleEdges],
    (edge) => formatPath(fullGraph.cycleWitness(edge))
  );
  check(
    'static Agent boundary path',
    staticGraph.boundary.edges,
    baseline.staticBoundaryEdges,
    (edge) => formatPath(staticGraph.boundary.witness(edge))
  );
  check(
    'potential Agent boundary path, not observed startup',
    fullGraph.boundary.edges,
    [...baseline.staticBoundaryEdges, ...baseline.lazyOnlyBoundaryEdges],
    (edge) => formatPath(fullGraph.boundary.witness(edge))
  );
  check(
    'unresolved runtime load',
    graph.dynamics,
    baseline.unresolvedDynamicImports,
    ({ from, line, reason, expression }) => `${from}:${line} [${reason}] ${expression}`
  );
  for (const { from, to, line } of graph.unresolved)
    issues.push(`Unresolved static source import: ${from}:${line} -> ${to}`);
  t.diagnostic('Static SCCs: ' + JSON.stringify(staticGraph.components));
  t.diagnostic(
    'SCCs with lazy edges (not loading evidence): ' + JSON.stringify(fullGraph.components)
  );
  t.diagnostic('Unresolved runtime loads: ' + JSON.stringify([...graph.dynamics.values()]));
  assert.deepEqual(issues, [], 'Unexpected or retired dependencies (see relative source paths)');
  for (const entry of ['src/child/method-prompt.mts', 'src/child/specialist-profiles.mts']) {
    assert.ok(files.has(entry), entry);
    const { boundary } = inspectDependencies(graph, {
      entry,
      includeDynamic: false,
      denied: (name) =>
        ['src/child/runner.mts', 'src/runtime/driver.mts', 'src/tools/host.mts'].includes(name)
    });
    assert.deepEqual(
      [...boundary.edges.values()].map((edge) => formatPath(boundary.witness(edge))),
      [],
      'Reading a Child method or profile must not load the executor'
    );
  }
  const financeIntent = 'src/finance/portfolio-intent.mts';
  assert.ok(files.has(financeIntent));
  assert.ok(!files.has('src/gui/portfolio-intent.mts'), 'No native GUI forwarding layer');
  for (const entry of [
    financeIntent,
    'src/owner-memory/account.mts',
    'src/owner-memory/recall.mts',
    'src/portfolio-ledger/workspace-query.mts'
  ]) {
    assert.ok(files.has(entry), entry);
    const { boundary } = inspectDependencies(graph, {
      entry,
      includeDynamic: true,
      denied: (name) => /^src\/(?:gui|gui-host|account-ui|guest-ui)\//.test(name)
    });
    assert.deepEqual(
      [...boundary.edges.values()].map((edge) => formatPath(boundary.witness(edge))),
      [],
      entry + ' must not need GUI or host code'
    );
  }
  for (const from of [
    'src/gui/gui.mts',
    'src/gui-host/server.mts',
    'src/owner-memory/account.mts',
    'src/owner-memory/recall.mts',
    'src/portfolio-ledger/workspace-query.mts'
  ])
    assert.ok(
      graph.edges.has(edgeKey({ from, to: financeIntent, kind: 'static' })),
      from + ' uses the same finance owner'
    );
  // The Child call/routing module receives a real Runtime from the composing
  // host. It must not choose or import a product Runtime itself.
  const runner = inspectDependencies(graph, {
    entry: 'src/child/runner.mts',
    includeDynamic: true,
    denied: (name) =>
      ['src/composition/runtime.mts', 'src/runtime/driver.mts', 'src/tools/host.mts'].includes(name)
  });
  assert.deepEqual(
    [...runner.boundary.edges.values()].map((edge) => formatPath(runner.boundary.witness(edge))),
    [],
    'Child routing is an internal call contract, not the product composition owner'
  );
  // Metadata and source readers must not transitively initialize task
  // execution or ticket writers, including through lazy imports.
  const execution = new Set([
    'src/research-project/project.mts',
    'src/admission/owner.mts',
    'src/runtime/driver.mts',
    'src/composition/runtime.mts',
    'src/session/owner.mts',
    'src/child/execution.mts',
    'src/tools/host.mts'
  ]);
  for (const entry of [
    'src/research-project/project-reader.mts',
    'src/research-project/material-selection.mts',
    'src/web/acquisition.mts',
    'src/finance/planning/goal-risk-cli.mts',
    'src/portfolio-ledger/private-cli.mts',
    'src/gui-host/jaeger-receipt-owner.mts',
    'src/gui-host/migrate-daily.mts'
  ]) {
    assert.ok(files.has(entry), entry);
    const { boundary } = inspectDependencies(graph, {
      entry,
      includeDynamic: true,
      denied: (name) => execution.has(name)
    });
    assert.deepEqual(
      [...boundary.edges.values()].map((edge) => formatPath(boundary.witness(edge))),
      [],
      entry
    );
  }
  assert.ok(
    !graph.edges.has(
      edgeKey({
        from: 'src/artifacts/source.mts',
        to: 'src/artifacts/result-store.mts',
        kind: 'static'
      })
    ),
    'The existing StoredSource type-only link must not become a runtime dependency'
  );
});

test('AST recognizes runtime imports and re-exports but not type-only clauses or comments', () => {
  const fixtures = new Map([
    [
      'app.mts',
      `
      import type { Whole } from './type.mts';
      import { type Inline } from './type.mts';
      export { type Inline } from './type.mts';
      export type * from './type.mts';
      type Extracted = typeof import('./type.mts');
      // import('./type.mts')
      const text = "import('./type.mts')";
      import { type Option, use } from './value.mts';
      export * as value from './reexport.mts';
      import './effect.mts';
      import {} from './empty.mts';
      const load = () => import(\`./lazy.mts\`);
      const missing = () => import('./not-here.mts');
      const dynamic = () => import(name);
      const second = () => import(name);
    `
    ],
    ...['type', 'value', 'reexport', 'effect', 'empty', 'lazy'].map((name) => [name + '.mts', ''])
  ]);
  const graph = collectDependencies(fixtures);
  assert.deepEqual(tupleKeys(graph.edges), [
    ['app.mts', 'dynamic', 'lazy.mts'],
    ['app.mts', 'static', 'effect.mts'],
    ['app.mts', 'static', 'empty.mts'],
    ['app.mts', 'static', 'reexport.mts'],
    ['app.mts', 'static', 'value.mts']
  ]);
  assert.deepEqual(tupleKeys(graph.dynamics), [
    ['app.mts', 'computed', 'name', 2],
    ['app.mts', 'computed', 'name'],
    ['app.mts', 'unresolved', './not-here.mts']
  ]);
});

test('replacing an edge at the same SCC size or widening a cycle yields a concrete back path', () => {
  const options = { entry: null, denied: () => false };
  const fixture = (arcs, includeExtra) =>
    new Map(
      Object.entries(arcs).map(([from, to]) => [
        from + '.mts',
        `import "./${to}.mts";` + (includeExtra && from === 'c' ? 'import "./d.mts";' : '')
      ])
    );
  const original = fixture({ a: 'b', b: 'c', c: 'a' }, false);
  const changed = fixture({ a: 'c', b: 'a', c: 'b' }, false);
  const [before] = modes(collectDependencies(original), options);
  const [after] = modes(collectDependencies(changed), options);
  assert.deepEqual(before.components, after.components);
  const added = additions(after.cyclicEdges, tupleKeys(before.cyclicEdges));
  assert.equal(added.length, 3);
  assert.equal(
    formatPath(after.cycleWitness(added[0])),
    'a.mts:1 --static--> c.mts:1 --static--> b.mts:1 --static--> a.mts'
  );
  const [larger] = modes(
    collectDependencies(fixture({ a: 'b', b: 'c', c: 'a', d: 'a' }, true)),
    options
  );
  assert.deepEqual(larger.components, [['a.mts', 'b.mts', 'c.mts', 'd.mts']]);
  assert.equal(additions(larger.cyclicEdges, tupleKeys(before.cyclicEdges)).length, 2);
  assert.equal(retired(new Map(), tupleKeys(before.cyclicEdges)).length, 3);
});

test('a new route to the same denied module fails without treating a lazy hop as static', () => {
  const options = { entry: 'cli.mjs', denied: (file) => file === 'product.mts' };
  const files = new Map([
    ['cli.mjs', "import './adapter.mts'"],
    ['adapter.mts', "export const lazy = () => import('./product.mts')"],
    ['proxy.mts', "export * from './adapter.mts'"],
    ['product.mts', "import './adapter.mts'"]
  ]);
  const [staticGraph, fullGraph] = modes(collectDependencies(files), options);
  assert.deepEqual(staticGraph.components, []);
  assert.equal(staticGraph.boundary.edges.size, 0);
  assert.deepEqual(fullGraph.components, [['adapter.mts', 'product.mts']]);
  files.set('cli.mjs', "import './adapter.mts'; import './proxy.mts'");
  const [, after] = modes(collectDependencies(files), options);
  const added = additions(after.boundary.edges, tupleKeys(fullGraph.boundary.edges));
  assert.equal(added.length, 2);
  assert.equal(
    formatPath(after.boundary.witness(added[0])),
    'cli.mjs:1 --static--> proxy.mts:1 --static--> adapter.mts:1 --dynamic--> product.mts'
  );
});

test('createRequire follows the local Node binding only and never guesses a computed target', () => {
  const files = new Map([
    [
      'src/entry.mts',
      `
      import { createRequire as make } from 'node:module';
      import type { createRequire as typeMaker } from 'node:module';
      import { type createRequire as inlineMaker } from 'node:module';
      import './static.mts';
      const loader = make(import.meta.url);
      export function maybe(flag, target) {
        if (flag) loader('./policy.mts');
        loader(target); loader(); loader('./missing.mts');
        loader.resolve('./ignore.mts');
        return import('./lazy.mts');
      }
      function shadow(loader) { return loader('./ignore.mts'); }
      function other(make) { const x = make(import.meta.url); return x('./ignore.mts'); }
      const external = make('/different/root'); external('./ignore.mts');
      const ghost = typeMaker(import.meta.url); ghost('./ignore.mts');
      const inline = inlineMaker(import.meta.url); inline('./ignore.mts');
      make(import.meta.url)('./direct.mts');
    `
    ],
    ...['policy', 'ignore', 'static', 'lazy', 'direct'].map((n) => ['src/' + n + '.mts', ''])
  ]);
  const graph = collectDependencies(files);
  assert.deepEqual(tupleKeys(graph.edges), [
    ['src/entry.mts', 'dynamic', 'src/lazy.mts'],
    ['src/entry.mts', 'require', 'src/direct.mts'],
    ['src/entry.mts', 'require', 'src/policy.mts'],
    ['src/entry.mts', 'static', 'src/static.mts']
  ]);
  assert.deepEqual(tupleKeys(graph.dynamics), [
    ['src/entry.mts', 'require-computed', '<missing>'],
    ['src/entry.mts', 'require-computed', 'target'],
    ['src/entry.mts', 'require-unresolved', './missing.mts']
  ]);
  const [staticGraph, fullGraph] = modes(graph, {
    entry: 'src/entry.mts',
    denied: (n) => n === 'src/policy.mts'
  });
  assert.equal(staticGraph.boundary.edges.size, 0);
  assert.deepEqual(tupleKeys(fullGraph.boundary.edges), [
    ['src/entry.mts', 'require', 'src/policy.mts']
  ]);
});
