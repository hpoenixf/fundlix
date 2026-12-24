import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import { sha256 } from '../src/artifacts/source.mts';
import { readBrowserAsset } from '../src/gui-host/browser-assets.mts';
import { startPreparedAccountFixture } from './fixtures/account-site-fixture.mjs';

const origin = 'https://agent.example.test',
  host = new URL(origin).host;
const creds = [
  { email: 'operator-one@example.test', password: 'local-fixture-password-one' },
  { email: 'operator-two@example.test', password: 'local-fixture-password-two' }
];
const cookieName = '__Secure-open-etf-account.session_token';
const attrs = '; Path=/; HttpOnly; Secure; SameSite=Strict';
const tokenOf = (headers) => headers.get('cookie')?.split(';')[0].split('=')[1];
function fixtureAuth() {
  const active = new Map(),
    seen = [];
  let failure = false,
    throttled = false;
  return {
    seen,
    expireSessions() {
      active.clear();
    },
    setThrottled(v) {
      throttled = v;
    },
    setUnavailable(v) {
      failure = v;
    },
    async getSession(headers) {
      if (failure) throw Error('test db unavailable');
      return active.get(tokenOf(headers)) ?? null;
    },
    async handler(req) {
      const path = new URL(req.url).pathname;
      seen.push({ path, ip: req.headers.get('x-forwarded-for') });
      if (path.endsWith('/email')) {
        if (throttled) return new Response('', { status: 429 });
        const b = await req.json(),
          index = creds.findIndex((c) => c.email === b.email && c.password === b.password);
        if (index < 0) return new Response('', { status: 401 });
        const token = randomBytes(20).toString('hex');
        active.set(token, { user: { id: 'fixture-' + index } });
        return Response.json(
          { unwantedToken: token },
          { headers: { 'set-cookie': cookieName + '=' + token + attrs } }
        );
      }
      active.delete(tokenOf(req.headers));
      return Response.json({}, { headers: { 'set-cookie': cookieName + '=; Max-Age=0' + attrs } });
    }
  };
}
async function workspace(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/accounts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
function send(app, path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const bytes = body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: app.port,
        path,
        method,
        headers: {
          Host: host,
          ...(method === 'POST' ? { Origin: origin } : {}),
          ...(bytes ? { 'content-type': 'application/json', 'content-length': bytes.length } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          let value;
          try {
            value = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, text, value, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    req.end(bytes);
  });
}
const mutation = (app, path, body, cookie, headers) =>
  send(app, path, { method: 'POST', body, cookie, headers });
async function signIn(app, body) {
  const r = await mutation(app, '/api/auth/sign-in/email', body, undefined, {
    'x-forwarded-for': '192.0.2.44'
  });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.value, { status: 'signed-in' });
  const header = r.headers['set-cookie'][0];
  assert.match(header, /; HttpOnly/i);
  assert.match(header, /; Secure/i);
  assert.match(header, /; SameSite=Strict/i);
  assert.doesNotMatch(header, /; Domain=/i);
  return header.split(';')[0];
}
async function createSyntheticReport(app, cookie) {
  const w = await send(app, '/api/workspace', { cookie });
  assert.equal(w.status, 200);
  const c = await mutation(app, '/api/conversations', {}, cookie);
  assert.equal(c.status, 201);
  const id = c.value.id,
    messageId = 'm-synthetic' + Date.now();
  const turn = await mutation(
    app,
    '/api/conversations/' + id + '/messages',
    {
      messageId,
      question: 'fixture report for isolation',
      sourceId: w.value.sources[0].id
    },
    cookie
  );
  assert.equal(turn.status, 202, turn.text);
  const detailPath = '/api/conversations/' + id,
    reportPath = detailPath + '/messages/' + messageId + '/report.md';
  let deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await send(app, reportPath, { cookie });
    if (result.status === 200)
      return { projectId: w.value.projectId, detailPath, reportPath, sha256: sha256(result.text) };
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail('fixture report not ready');
}
test('auth is a mandatory backend boundary; only intended public paths are exposed', async (t) => {
  const auth = fixtureAuth(),
    root = await workspace(t),
    app = await startPreparedAccountFixture({
      projectRoot: root,
      origin,
      auth,
      subjects: ['fixture-0', 'fixture-1']
    });
  t.after(() => app.close());
  assert.equal((await send(app, '/')).status, 303);
  const login = await send(app, '/account/login');
  assert.equal(login.status, 200);
  assert.match(login.headers['content-security-policy'], /style-src 'self'/);
  assert.match(login.text, /href="\/account\/login.css"/);
  const css = await send(app, '/account/login.css');
  assert.equal(css.status, 200);
  assert.match(css.headers['content-type'], /^text\/css/);
  assert.match(css.text, /min-height: 44px/);
  // Temporary compatibility pins: the earlier public release artifact's
  // generated JS and unchanged old HTML/CSS sources, not a runtime version gate.
  assert.equal(
    sha256(login.text),
    'c5bb6906862354ff80404a58c225a0e17d543bfbc6f42032ab6017ca9a54b34f'
  );
  assert.equal(
    sha256(css.text),
    'abff6addfee2cb5c7d102f00f6b7abd3003621898fadffe5d714f98ed0d29750'
  );
  const loginScript = await send(app, '/account/login.mjs');
  assert.equal(loginScript.status, 200);
  assert.equal(
    sha256(loginScript.text),
    '7470da60c6f8bd9e4f3c36b79ecd3db8f7f43149a3defaf564dd6d8e80265d8d'
  );
  assert.equal((await send(app, '/account/login-native.mjs')).status, 401);
  for (const path of [
    '/api/workspace',
    '/gui.mjs',
    '/gui.css',
    '/workspace-card.mjs',
    '/workspace-action-card.mjs',
    '/markdown.mjs',
    '/markdown-citations.mjs',
    '/vendor/marked-16.4.2.mjs',
    '/financial-chart-view.mjs',
    '/api/conversations/c/m/m/report.md'
  ])
    assert.equal((await send(app, path)).status, 401, path);
  assert.equal((await mutation(app, '/api/conversations', {})).status, 401);
  assert.equal((await mutation(app, '/api/auth/sign-up/email', creds[0])).status, 404);
  assert.equal(
    (await mutation(app, '/api/auth/sign-in/email', creds[0], undefined, { Origin: '' })).status,
    403
  );
  assert.equal(
    (
      await mutation(app, '/api/auth/sign-in/email', creds[0], undefined, {
        Origin: 'https://wrong.example.test'
      })
    ).status,
    403
  );
  assert.equal(
    (
      await send(app, '/api/workspace', {
        headers: { Host: 'forwarded.example.test', 'X-Forwarded-Host': host }
      })
    ).status,
    403
  );
  assert.equal((await send(app, '/api/workspace?userId=someone')).status, 400);
  assert.equal(
    (await send(app, '/api/workspace', { headers: { 'X-Agent-User-Id': 'someone' } })).status,
    400
  );
  assert.equal((await send(app, '/api/%61uth/sign-up/email')).status, 400);
  assert.equal(auth.seen.length, 0);
  auth.setUnavailable(true);
  assert.equal((await send(app, '/api/workspace')).status, 503);
});
test('an account listener never starts without a fixed set of prepared Workspaces', async () => {
  const auth = fixtureAuth();
  await assert.rejects(startAccountSite({ origin, auth }), { code: 'ACCOUNT_SITE_CONFIG' });
  await assert.rejects(startAccountSite({ origin, auth, preparedWorkspaces: new Map() }), {
    code: 'ACCOUNT_SITE_CONFIG'
  });
  // Mutating the caller's map after listener creation cannot add a subject.
  const binding = {
    handle: async (_req, res) => {
      res.end('original-workspace');
    },
    close: async () => {}
  };
  const initial = new Map([[accountProjectBasename('fixture-0'), binding]]);
  const app = await startAccountSite({ origin, auth, preparedWorkspaces: initial });
  try {
    initial.clear();
    initial.set(accountProjectBasename('fixture-1'), binding);
    const one = await signIn(app, creds[0]);
    assert.equal((await send(app, '/api/workspace', { cookie: one })).text, 'original-workspace');
    const other = await mutation(app, '/api/auth/sign-in/email', creds[1]);
    assert.equal(other.status, 401);
    assert.equal(other.headers['set-cookie'], undefined);
  } finally {
    await app.close();
  }
});
test('two accounts have distinct durable Projects and old cookies cannot replay after logout', async (t) => {
  const root = await workspace(t),
    auth = fixtureAuth(),
    app = await startPreparedAccountFixture({
      projectRoot: root,
      origin,
      auth,
      subjects: ['fixture-0', 'fixture-1']
    });
  t.after(() => app.close());
  const a = await signIn(app, creds[0]),
    b = await signIn(app, creds[1]);
  for (const path of [
    '/markdown.mjs',
    '/markdown-citations.mjs',
    '/vendor/marked-16.4.2.mjs',
    '/financial-chart-view.mjs',
    '/owner-memory.mjs',
    '/workspace-card.mjs',
    '/workspace-action-card.mjs',
    '/home-recommendations.mjs',
    '/schedule-management-page.mjs'
  ]) {
    const asset = await send(app, path, { cookie: a });
    assert.equal(asset.status, 200, path);
    assert.match(asset.headers['content-type'], /^text\/javascript/);
  }
  const html = (await send(app, '/', { cookie: a })).text;
  assert.match(html, /<div id="daily-watch" hidden>/);
  assert.match(html, /<button id="schedule-management-link"[^>]* hidden>/);
  assert.match(html, /<button id="owner-memory-link"[^>]* hidden>/);
  assert.match(html, /<section id="schedule-management-page"[^>]* hidden>/);
  const scheduleCss = await send(app, '/schedule-management-page.css', { cookie: a });
  assert.equal(scheduleCss.status, 200);
  assert.match(scheduleCss.headers['content-type'], /^text\/css/);
  assert.match(html, /<details id="owner-tool-catalog" class="composer-option" hidden>/);
  assert.match(html, /<details id="pdf-picker" class="composer-option" hidden>/);
  const caps = (await send(app, '/api/workspace', { cookie: a })).value.capabilities;
  for (const cap of [
    'financial-chart-skill',
    'financial-chart-auto',
    'daily-watch',
    'schedule-management',
    'owner-memory',
    'home-recommendations',
    'home-recommendations-schedule',
    'pdf-attachment'
  ])
    assert.equal(caps.includes(cap), false, cap);
  assert.ok(auth.seen.every((x) => x.ip === null));
  const report = await createSyntheticReport(app, a);
  const own = await send(app, report.reportPath, { cookie: a });
  assert.equal(sha256(own.text), report.sha256);
  const progressPath = report.reportPath.replace(/report[.]md$/, 'progress');
  const progress = await send(app, progressPath, { cookie: a });
  assert.equal(progress.status, 200);
  assert.equal(progress.value.schemaVersion, 'gui-research-progress@1');
  assert.doesNotMatch(progress.text, /fixture report for isolation/);
  assert.equal((await send(app, progressPath)).status, 401);
  assert.equal((await send(app, progressPath, { cookie: b })).status, 404);
  const sibling = await send(app, '/api/workspace', { cookie: b });
  assert.notEqual(report.projectId, sibling.value.projectId);
  assert.deepEqual(sibling.value.conversations, []);
  assert.equal((await send(app, report.detailPath, { cookie: b })).status, 404);
  assert.equal((await send(app, report.reportPath, { cookie: b })).status, 404);
  assert.equal((await mutation(app, '/api/auth/sign-out', {}, a)).status, 200);
  assert.equal((await send(app, report.reportPath, { cookie: a })).status, 401);
  assert.equal((await send(app, '/api/workspace', { cookie: b })).status, 200);
  const again = await signIn(app, creds[0]);
  await app.close();
  const reopen = await startPreparedAccountFixture({
    projectRoot: root,
    origin,
    auth,
    subjects: ['fixture-0', 'fixture-1']
  });
  t.after(() => reopen.close());
  assert.equal(
    sha256((await send(reopen, report.reportPath, { cookie: again })).text),
    report.sha256
  );
  const coldProgress = await send(reopen, progressPath, { cookie: again });
  assert.equal(coldProgress.status, 200);
  assert.equal(coldProgress.text, progress.text);
  assert.equal((await send(reopen, progressPath, { cookie: a })).status, 401);
  assert.equal((await send(reopen, progressPath, { cookie: b })).status, 404);
});
test('operator cookie policy fails closed and unsafe subject cannot become a filesystem path', async (t) => {
  const root = await workspace(t);
  const auth = {
    getSession: async () => ({ user: { id: '../escape' } }),
    handler: async () => new Response('', { headers: { 'set-cookie': 'sid=weak; SameSite=Lax' } })
  };
  const app = await startPreparedAccountFixture({
    projectRoot: root,
    origin,
    auth,
    subjects: ['present']
  });
  t.after(() => app.close());
  assert.equal((await mutation(app, '/api/auth/sign-in/email', creds[0])).status, 503);
  assert.equal((await send(app, '/api/workspace')).status, 503);
  assert.throws(() => accountProjectBasename('../escape'), { code: 'ACCOUNT_SUBJECT_UNAVAILABLE' });
  await assert.rejects(
    startAccountSite({
      origin: 'https://unsafe.example.test/path',
      auth,
      preparedWorkspaces: new Map()
    }),
    { code: 'ACCOUNT_ORIGIN_CONFIG' }
  );
});
test('canonical account commands reject SQLite configuration without creating a listener or state', async (t) => {
  const root = await workspace(t);
  const config = join(root, 'config.json');
  const common = { origin, secretFile: join(root, 'secret'), stateDir: join(root, 'legacy') };
  const actionConfigs = [
    [
      'serve',
      { ...common, projectRoot: join(root, 'projects'), port: 0 },
      'ACCOUNT_PG_SITE_CONFIG'
    ],
    ['migrate', common, 'ACCOUNT_PG_CLI_CONFIG'],
    [
      'provision',
      { ...common, name: 'One', email: 'one@example.test', passwordFile: join(root, 'password') },
      'ACCOUNT_PG_CLI_CONFIG'
    ]
  ];
  for (const [action, data, expected] of actionConfigs) {
    await writeFile(config, JSON.stringify(data), { mode: 0o600 });
    const r = spawnSync(process.execPath, ['src/account-cli.mjs', action, '--config', config], {
      env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, LANG: 'C.UTF-8' },
      encoding: 'utf8',
      timeout: 8000
    });
    assert.equal(r.error, undefined);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim(), expected);
    assert.deepEqual(await readdir(root), ['config.json']);
  }
});
test('logout does not claim revocation if a previously issued cookie still resolves', async (t) => {
  const root = await workspace(t);
  const auth = {
    getSession: async (headers) => (headers.has('cookie') ? { user: { id: 'present' } } : null),
    handler: async () =>
      new Response(null, { headers: { 'set-cookie': cookieName + '=; Max-Age=0' + attrs } })
  };
  const app = await startPreparedAccountFixture({
    projectRoot: root,
    origin,
    auth,
    subjects: ['present']
  });
  t.after(() => app.close());
  const r = await mutation(app, '/api/auth/sign-out', {}, cookieName + '=stale');
  assert.equal(r.status, 503);
  assert.equal(r.value.error, 'ACCOUNT_REVOCATION_UNVERIFIED');
  assert.equal(r.headers['set-cookie'], undefined);
});

test('private operator authorization requires the enrolled, current owner session', async (t) => {
  const auth = fixtureAuth(),
    probe = '/api/account/operator-authorization';
  let delegated = 0;
  const binding = {
    handle: async (_req, res) => {
      delegated++;
      res.end('not-an-authorization-receipt');
    },
    close: async () => {}
  };
  const owner = accountProjectBasename('fixture-0'),
    other = accountProjectBasename('fixture-1'),
    preparedWorkspaces = new Map([
      [owner, binding],
      [other, binding]
    ]);
  const options = { origin, auth, preparedWorkspaces, operatorOwner: owner };
  const app = await startAccountSite(options);
  t.after(() => app.close());
  options.operatorOwner = other;
  assert.deepEqual((await send(app, '/api/account/status')).value, { authenticated: false });
  assert.equal((await send(app, probe)).status, 401);
  assert.equal((await send(app, probe, { cookie: cookieName + '=invalid' })).status, 401);
  const a = await signIn(app, creds[0]),
    b = await signIn(app, creds[1]);
  assert.deepEqual((await send(app, '/api/account/status', { cookie: b })).value, {
    authenticated: true
  });
  const grant = await send(app, probe, { cookie: a });
  assert.equal(grant.status, 204);
  assert.equal(grant.text, '');
  assert.equal(grant.headers['cache-control'], 'no-store');
  assert.equal(grant.headers['set-cookie'], undefined);
  assert.equal((await send(app, probe, { cookie: b })).status, 403);
  assert.equal((await send(app, probe, { method: 'HEAD', cookie: a })).status, 403);
  assert.equal((await mutation(app, probe, {}, a)).status, 403);
  assert.equal((await send(app, probe + '?anything=1', { cookie: a })).status, 403);
  assert.equal((await send(app, probe + '?userId=fixture-0', { cookie: a })).status, 400);
  assert.equal(
    (await send(app, probe, { cookie: b, headers: { 'X-Agent-User-Id': 'fixture-0' } })).status,
    400
  );
  assert.equal((await send(app, probe, { cookie: a + '; ' + b })).status, 400);
  assert.equal(
    (await send(app, probe, { cookie: a, headers: { Origin: 'https://wrong.example.test' } }))
      .status,
    403
  );
  assert.equal(
    (await send(app, probe, { cookie: a, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status,
    403
  );
  assert.equal(
    (await send(app, probe, { cookie: a, headers: { 'Sec-Fetch-Site': 'same-site' } })).status,
    403
  );
  assert.equal(
    (await send(app, probe, { cookie: a, headers: { 'Sec-Fetch-Site': 'same-origin' } })).status,
    204
  );
  const withoutOperator = await startAccountSite({ origin, auth, preparedWorkspaces });
  t.after(() => withoutOperator.close());
  assert.deepEqual((await send(withoutOperator, '/api/account/status', { cookie: a })).value, {
    authenticated: true
  });
  assert.equal((await send(withoutOperator, probe, { cookie: a })).status, 403);
  await assert.rejects(
    startAccountSite({
      origin,
      auth,
      preparedWorkspaces,
      operatorOwner: accountProjectBasename('unmounted')
    }),
    { code: 'ACCOUNT_SITE_CONFIG' }
  );
  auth.setUnavailable(true);
  const unavailable = await send(app, probe, { cookie: a });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(unavailable.value, { error: 'ACCOUNT_SESSION_UNAVAILABLE' });
  auth.setUnavailable(false);
  assert.equal((await mutation(app, '/api/auth/sign-out', {}, a)).status, 200);
  assert.equal((await send(app, probe, { cookie: a })).status, 401);
  assert.equal(delegated, 0);
});

test('single-password is exclusively mapped server-side to the existing account and session', async (t) => {
  const auth = fixtureAuth();
  const binding = {
    handle: async (_req, res) => {
      res.end('original-workspace');
    },
    close: async () => {}
  };
  const preparedWorkspaces = new Map([[accountProjectBasename('fixture-0'), binding]]);
  await assert.rejects(
    startAccountSite({
      origin,
      auth,
      singleAccountEmail: creds[0].email,
      preparedWorkspaces: new Map([
        ...preparedWorkspaces,
        [accountProjectBasename('fixture-1'), binding]
      ])
    }),
    { code: 'ACCOUNT_SITE_CONFIG' }
  );
  const app = await startAccountSite({
    origin,
    auth,
    preparedWorkspaces,
    singleAccountEmail: creds[0].email
  });
  t.after(() => app.close());
  const read = await send(app, '/api/account/status');
  assert.deepEqual(read.value, { authenticated: false, loginMode: 'single-password' });
  const nativeHtml = await readFile(
    new URL('../src/account-ui/login-native.html', import.meta.url),
    'utf8'
  );
  const nativeCss = await readFile(
    new URL('../src/account-ui/login-native.css', import.meta.url),
    'utf8'
  );
  const nativeScript = (await readBrowserAsset('login-native.mjs')).toString();
  for (const endpoint of ['/account/login', '/account/', '/account']) {
    const response = await send(app, endpoint);
    assert.equal(response.status, 200);
    assert.equal(response.text, nativeHtml);
  }
  assert.equal((await send(app, '/account/login.css')).text, nativeCss);
  assert.equal((await send(app, '/account/login.mjs')).text, nativeScript);
  assert.equal((await send(app, '/account/login-native.mjs')).status, 401);
  for (const endpoint of ['/account/login', '/account/login.mjs', '/api/account/status']) {
    const result = await send(app, endpoint);
    assert.equal(result.status, 200);
    assert.ok(!result.text.includes(creds[0].email));
    assert.ok(!result.text.includes(creds[0].password));
  }
  const login = (body, headers) =>
    mutation(app, '/api/auth/sign-in/email', body, undefined, headers);
  for (const body of [creds[0], creds[1], { password: creds[0].password, subject: 'fixture-1' }])
    assert.equal((await login(body)).status, 400);
  // The compatibility UI never adds a second public AccountSite sign-in route.
  const legacyRoute = await mutation(app, '/api/auth/sign-in/password', {
    password: creds[0].password
  });
  assert.equal(legacyRoute.status, 404);
  assert.equal(auth.seen.length, 0);
  const wrong = await login({ password: creds[1].password });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers['set-cookie'], undefined);
  auth.setThrottled(true);
  assert.equal((await login({ password: creds[0].password })).status, 429);
  auth.setThrottled(false);
  assert.equal(
    (await login({ password: creds[0].password }, { Origin: 'https://other.example.test' })).status,
    403
  );
  let cookie = await signIn(app, { password: creds[0].password });
  assert.deepEqual((await send(app, '/api/account/status', { cookie })).value, {
    authenticated: true,
    loginMode: 'single-password'
  });
  assert.equal((await send(app, '/api/workspace', { cookie })).text, 'original-workspace');
  assert.equal((await mutation(app, '/api/auth/sign-out', {}, cookie)).status, 200);
  assert.equal((await send(app, '/api/workspace', { cookie })).status, 401);
  cookie = await signIn(app, { password: creds[0].password });
  auth.expireSessions();
  assert.deepEqual((await send(app, '/api/account/status', { cookie })).value, {
    authenticated: false,
    loginMode: 'single-password'
  });
  assert.equal((await send(app, '/api/workspace', { cookie })).status, 401);
  // A server misconfiguration cannot mint a session for a different workspace.
  const unmounted = await startAccountSite({
    origin,
    auth,
    preparedWorkspaces,
    singleAccountEmail: creds[1].email
  });
  t.after(() => unmounted.close());
  const rejected = await mutation(unmounted, '/api/auth/sign-in/email', {
    password: creds[1].password
  });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers['set-cookie'], undefined);
});
