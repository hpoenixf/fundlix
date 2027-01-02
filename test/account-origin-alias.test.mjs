import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import {
  accountProjectBasename,
  accountRequestOrigin,
  accountRequestSession,
  startAccountSite
} from '../src/account/site.mts';
import {
  accountOriginPolicy,
  configuredAccountOriginAliases,
  selectMountedAccountOrigin
} from '../src/gui-host/origin-policy.mts';

const stage = 'https://old-stage.example.test';
const stageAlias = 'https://new-stage.example.test';
const production = 'https://old-prod.example.test';
const prodAlias = 'https://new-prod.example.test';
const subject = 'synthetic-owner';
const cookieName = '__Secure-open-etf-account.session_token';
const attrs = '; Secure; HttpOnly; SameSite=Strict; Path=/';

function fakeAuth(primary) {
  let n = 0;
  const sessions = new Set();
  const requests = [];
  const token = (headers) => headers.get('cookie')?.split('=')[1];
  return {
    requests,
    async handler(req) {
      requests.push({ url: req.url, origin: req.headers.get('origin') });
      assert.equal(new URL(req.url).origin, primary);
      assert.equal(req.headers.get('origin'), primary);
      if (req.url.endsWith('/sign-out')) {
        sessions.delete(token(req.headers));
        return new Response('{}', {
          headers: { 'set-cookie': cookieName + '=; Max-Age=0' + attrs }
        });
      }
      const body = await req.json();
      assert.equal(body.password, 'synthetic-password');
      const value = 'fixture-session-' + ++n;
      sessions.add(value);
      return new Response('{}', { headers: { 'set-cookie': cookieName + '=' + value + attrs } });
    },
    async getSession(headers) {
      return sessions.has(token(headers)) ? { user: { id: subject } } : null;
    }
  };
}

async function fixture(primary, alias, t) {
  const auth = fakeAuth(primary);
  const captured = [];
  const policy = accountOriginPolicy(primary, alias ? [alias] : []);
  const site = await startAccountSite({
    origin: primary,
    ...(alias ? { originAliases: [alias] } : {}),
    auth,
    singleAccountEmail: 'fixture@example.test',
    operatorOwner: accountProjectBasename(subject),
    preparedWorkspaces: new Map([
      [
        accountProjectBasename(subject),
        {
          async handle(req, res) {
            const sealed = accountRequestOrigin(req, subject);
            // The actual GUI's shared mount gate, tested on the real
            // authenticated IncomingMessage from AccountSite.
            assert.equal(selectMountedAccountOrigin(policy, req, sealed), sealed);
            assert.throws(() => selectMountedAccountOrigin(policy, req, undefined));
            assert.throws(() =>
              selectMountedAccountOrigin(policy, req, prodAlias === sealed ? stageAlias : prodAlias)
            );
            assert.equal(accountRequestOrigin(req, 'wrong-subject'), undefined);
            assert.ok(await accountRequestSession(req, subject)?.());
            captured.push({ req, sealed });
            res.end(JSON.stringify({ sealed }));
          },
          async close() {}
        }
      ]
    ])
  });
  t.after(() => site.close());
  return { site, auth, captured };
}

function send(site, external, path, options = {}) {
  const method = options.method ?? 'GET';
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers = {
    Host: new URL(external).host,
    ...(method !== 'GET' && method !== 'HEAD' ? { Origin: external } : {}),
    ...(body
      ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      : {}),
    ...(options.cookie ? { Cookie: options.cookie } : {}),
    ...(options.headers ?? {})
  };
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: '127.0.0.1', port: site.port, path, method, headers },
      (res) => {
        const pieces = [];
        res.on('data', (x) => pieces.push(x));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(pieces).toString()
          })
        );
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

const signIn = (site, external, headers) =>
  send(site, external, '/api/auth/sign-in/email', {
    method: 'POST',
    body: { password: 'synthetic-password' },
    headers
  });

test('explicit origin configuration validates exact distinct HTTPS origins and environment', () => {
  assert.deepEqual(accountOriginPolicy(stage, [stageAlias]).origins, [stage, stageAlias]);
  // Cookies do not distinguish ports, while admission still matches exact Host.
  assert.throws(() => accountOriginPolicy(stage, [stage + ':8443']));
  assert.throws(() => accountOriginPolicy(stage, [stageAlias, stageAlias + ':8443']));
  const differentPort = stageAlias + ':8443';
  assert.deepEqual(accountOriginPolicy(stage, [differentPort]).origins, [stage, differentPort]);
  const portPolicy = accountOriginPolicy(stage, [differentPort]);
  const valid = {
    rawHeaders: ['Host', new URL(differentPort).host],
    headers: { host: new URL(differentPort).host }
  };
  assert.equal(portPolicy.select(valid).origin, differentPort);
  assert.throws(() =>
    portPolicy.select({
      rawHeaders: ['Host', new URL(stageAlias).host],
      headers: { host: new URL(stageAlias).host }
    })
  );
  assert.deepEqual(
    configuredAccountOriginAliases(stage, { environment: 'stage', origins: [stageAlias] }, 'stage'),
    { environment: 'stage', origins: [stageAlias] }
  );
  for (const value of [
    { environment: 'production', origins: [prodAlias] },
    { environment: 'stage', origins: [] },
    { environment: 'stage', origins: [stage] },
    { environment: 'stage', origins: [stage + ':8443'] },
    { environment: 'stage', origins: [stageAlias, stageAlias + ':8443'] },
    { environment: 'stage', origins: ['https://*.example.test'] },
    { environment: 'stage', origins: ['http://example.test'] },
    { environment: 'stage', origins: ['https://example.test/path'] },
    { environment: 'stage', origins: [stageAlias], extra: true }
  ])
    assert.throws(() => configuredAccountOriginAliases(stage, value, 'stage'));
});

test('old and explicit alias login work with primary-only internal auth and host-only cookies', async (t) => {
  const { site, auth, captured } = await fixture(stage, stageAlias, t);
  for (const external of [stage, stageAlias]) {
    const login = await send(site, external, '/account/login');
    assert.equal(login.status, 200);
    const anonymous = await send(site, external, '/api/workspace');
    assert.equal(anonymous.status, 401);
    const result = await signIn(site, external);
    assert.equal(result.status, 200);
    const issued = result.headers['set-cookie'][0];
    assert.match(issued, /Secure; HttpOnly; SameSite=Strict; Path=\//);
    assert.doesNotMatch(issued, /Domain=/i);
    const cookie = issued.split(';')[0];
    const workspace = await send(site, external, '/api/workspace', { cookie });
    assert.equal(workspace.status, 200);
    assert.equal(JSON.parse(workspace.text).sealed, external);
    assert.equal(accountRequestOrigin(captured.at(-1).req, subject), undefined);
    const logout = await send(site, external, '/api/auth/sign-out', {
      method: 'POST',
      body: {},
      cookie
    });
    assert.equal(logout.status, 200);
    assert.equal((await send(site, external, '/api/workspace', { cookie })).status, 401);
  }
  assert.equal(auth.requests.length, 4);
  assert.ok(auth.requests.every((r) => r.origin === stage && new URL(r.url).origin === stage));
});

test('mixed configured origins, cross-environment and forged forwarded host reject before auth', async (t) => {
  const { site, auth } = await fixture(stage, stageAlias, t);
  for (const [host, headers] of [
    [stageAlias, { Origin: stage }],
    [stage, { Origin: stageAlias }],
    [stageAlias, { Origin: prodAlias }],
    [prodAlias, { Origin: prodAlias }],
    [stageAlias, { Origin: '' }],
    [stageAlias, { 'Sec-Fetch-Site': 'cross-site' }],
    [prodAlias, { 'X-Forwarded-Host': new URL(stageAlias).host, Origin: stageAlias }]
  ]) {
    const r = await signIn(site, host, headers);
    assert.equal(r.status, 403);
  }
  assert.deepEqual(auth.requests, []);
  assert.equal((await send(site, prodAlias, '/account/login')).status, 403);
});

test('production and stage alias policies remain distinct, operator probe stays primary-only', async (t) => {
  const s = await fixture(stage, stageAlias, t);
  const p = await fixture(production, prodAlias, t);
  assert.equal((await send(s.site, prodAlias, '/account/login')).status, 403);
  assert.equal((await send(p.site, stageAlias, '/account/login')).status, 403);
  const result = await signIn(s.site, stageAlias);
  const cookie = result.headers['set-cookie'][0].split(';')[0];
  assert.equal(
    (await send(s.site, stageAlias, '/api/account/operator-authorization', { cookie })).status,
    403
  );
  assert.equal(
    (await send(s.site, stage, '/api/account/operator-authorization', { cookie })).status,
    204
  );
  assert.equal((await send(p.site, prodAlias, '/api/workspace', { cookie })).status, 401);
});

test('account aliases preserve the original memory scope and revalidate supplied sessions', async (t) => {
  const { accountMemory } = await import('../src/owner-memory/account.mts');
  const project = accountProjectBasename(subject);
  const original = accountMemory('unused', stage, project);
  const memory = accountMemory('unused', stage, project, [stageAlias]);
  const records = [{ body: 'synthetic existing memory' }];
  const list = t.mock.method(memory.store, 'list', async (scope) => {
    assert.equal(scope, original.scope);
    return records;
  });
  const read = (host, origin, active) =>
    memory.handle(
      new Request(host + '/api/owner/memories', { headers: { origin } }),
      async () => active
    );
  for (const host of [stage, stageAlias]) {
    const response = await read(host, host, true);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).memories, records);
    assert.equal((await read(host, host, false)).status, 404);
    assert.equal((await read(host, host === stage ? stageAlias : stage, true)).status, 403);
  }
  assert.equal((await read(prodAlias, prodAlias, true)).status, 403);
  assert.equal(list.mock.callCount(), 2);
});

test('no aliases preserves original strict one-host behavior', async (t) => {
  const { site } = await fixture(stage, undefined, t);
  assert.equal((await send(site, stage, '/account/login')).status, 200);
  assert.equal((await send(site, stageAlias, '/account/login')).status, 403);
});

test('duplicate Host, duplicate Origin and unsealed GUI mount are rejected', () => {
  const policy = accountOriginPolicy(stage, [stageAlias]);
  const host = new URL(stageAlias).host;
  const valid = {
    rawHeaders: ['Host', host, 'Origin', stageAlias],
    headers: { host, origin: stageAlias }
  };
  assert.equal(selectMountedAccountOrigin(policy, valid, stageAlias), stageAlias);
  assert.throws(() => selectMountedAccountOrigin(policy, valid, stage));
  assert.throws(() => policy.select({ ...valid, rawHeaders: [...valid.rawHeaders, 'Host', host] }));
  assert.throws(() =>
    policy.select({ ...valid, rawHeaders: [...valid.rawHeaders, 'Origin', stageAlias] })
  );
});

test('read requests require an omitted or exact Origin, not a present empty or malformed header', async (t) => {
  const { site, auth } = await fixture(stage, stageAlias, t);
  for (const external of [stage, stageAlias]) {
    for (const method of ['GET', 'HEAD']) {
      assert.equal((await send(site, external, '/account/login', { method })).status, 200);
      assert.equal(
        (await send(site, external, '/account/login', { method, headers: { Origin: external } }))
          .status,
        200
      );
      for (const origin of [
        '',
        'null',
        stage === external ? stageAlias : stage,
        prodAlias,
        external + '/'
      ]) {
        assert.equal(
          (await send(site, external, '/account/login', { method, headers: { Origin: origin } }))
            .status,
          403
        );
      }
    }
  }
  assert.deepEqual(auth.requests, []);
});

// Opt-in browser qualification. A private loopback TLS proxy routes ONLY the
// four synthetic hosts; neither public DNS nor real accounts are involved.
test(
  'native browser login isolates host-only sessions across old, alias and environment',
  { skip: !process.env.GUI_ORIGIN_PLAYWRIGHT, timeout: 45000 },
  async (t) => {
    const { chromium } = await import(process.env.GUI_ORIGIN_PLAYWRIGHT);
    const { createServer } = await import('node:https');
    const { execFileSync } = await import('node:child_process');
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { once } = await import('node:events');
    const local = await mkdtemp(join(process.cwd(), '.origin-browser-'));
    t.after(() => rm(local, { recursive: true, force: true }));
    const key = join(local, 'fixture.key');
    const cert = join(local, 'fixture.crt');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=origin-fixture.example.test',
        '-keyout',
        key,
        '-out',
        cert
      ],
      { stdio: 'ignore' }
    );
    const routes = new Map();
    const tls = createServer(
      { key: await readFile(key), cert: await readFile(cert) },
      (req, res) => {
        const upstream = routes.get(req.headers.host);
        if (!upstream) {
          res.writeHead(421).end();
          return;
        }
        const outgoing = request(
          {
            hostname: '127.0.0.1',
            port: upstream.port,
            method: req.method,
            path: req.url,
            headers: req.headers
          },
          (reply) => {
            res.writeHead(reply.statusCode, reply.headers);
            reply.pipe(res);
          }
        );
        outgoing.on('error', () => res.destroy());
        req.pipe(outgoing);
      }
    );
    t.after(() => new Promise((resolve) => tls.close(resolve)));
    tls.listen(0, '127.0.0.1');
    await once(tls, 'listening');
    const at = (value) => value + ':' + tls.address().port;
    const [old, alias, prod, prodNew] = [stage, stageAlias, production, prodAlias].map(at);
    const s = await fixture(old, alias, t);
    const p = await fixture(prod, prodNew, t);
    for (const [origin, site] of [
      [old, s.site],
      [alias, s.site],
      [prod, p.site],
      [prodNew, p.site]
    ]) {
      routes.set(new URL(origin).host, site);
    }
    const browser = await chromium.launch({
      executablePath: process.env.GUI_ORIGIN_CHROMIUM,
      headless: true,
      args: ['--no-proxy-server', '--host-resolver-rules=MAP *.example.test 127.0.0.1']
    });
    try {
      // The sole exception is the one ephemeral, synthetic self-signed TLS fixture.
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
      await ctx.route('**/*', (route) =>
        [old, alias, prod, prodNew].includes(new URL(route.request().url()).origin)
          ? route.continue()
          : route.abort()
      );
      const page = await ctx.newPage();
      const statusPage = await ctx.newPage();
      const status = async (origin) => {
        const response = await statusPage.goto(origin + '/api/account/status');
        assert.equal(response?.status(), 200);
        return await response.json();
      };
      const logout = async (origin) => {
        await page.goto(origin + '/account/login');
        await page.locator('#logout').waitFor({ state: 'visible' });
        await page.locator('#logout').click();
        await page.locator('#login').waitFor({ state: 'visible' });
        assert.equal((await status(origin)).authenticated, false);
        assert.equal((await ctx.cookies(origin)).length, 0);
      };
      const login = async (origin) => {
        await page.goto(origin + '/account/login');
        await page.locator('#login').waitFor({ state: 'visible' });
        await page.locator('#password').fill('synthetic-password');
        await page.locator('#login button').click();
        await page.waitForURL(origin + '/');
        assert.equal((await page.locator('body').innerText()).includes(origin), true);
        const cookies = await ctx.cookies(origin);
        assert.equal(cookies.length, 1);
        assert.equal(cookies[0].name, cookieName);
        assert.equal(cookies[0].domain, new URL(origin).hostname);
        assert.equal(cookies[0].secure, true);
        assert.equal(cookies[0].httpOnly, true);
        assert.equal(cookies[0].sameSite, 'Strict');
      };
      await login(alias);
      assert.equal((await status(alias)).authenticated, true);
      assert.equal((await status(old)).authenticated, false);
      assert.equal((await status(prodNew)).authenticated, false);
      assert.equal((await ctx.cookies(old)).length, 0);
      assert.equal((await ctx.cookies(prodNew)).length, 0);
      await login(old);
      assert.equal((await status(old)).authenticated, true);
      const before = s.auth.requests.length;
      // Test a cross-origin browser POST through fetch. It must not reach auth.
      const blocked = await page.evaluate(async (destination) => {
        try {
          const result = await fetch(destination + '/api/auth/sign-out', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: '{}'
          });
          return !result.ok;
        } catch {
          return true;
        }
      }, alias);
      assert.equal(blocked, true);
      assert.equal(s.auth.requests.length, before);
      assert.equal((await status(alias)).authenticated, true);
      await logout(alias);
      assert.equal((await status(old)).authenticated, true);
      assert.equal((await status(prod)).authenticated, false);
      assert.equal(p.auth.requests.length, 0);

      await login(prodNew);
      assert.equal((await status(prod)).authenticated, false);
      assert.equal((await status(alias)).authenticated, false);
      await login(prod);
      await logout(prodNew);
      assert.equal((await status(prod)).authenticated, true);
      assert.equal((await status(old)).authenticated, true);
      await logout(old);
      assert.equal((await status(prod)).authenticated, true);
      await logout(prod);
      assert.equal((await ctx.cookies()).length, 0);
      await ctx.close();
    } finally {
      await browser.close();
    }
  }
);
