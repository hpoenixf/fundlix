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
  assert.deepEqual(
    configuredAccountOriginAliases(stage, { environment: 'stage', origins: [stageAlias] }, 'stage'),
    { environment: 'stage', origins: [stageAlias] }
  );
  for (const value of [
    { environment: 'production', origins: [prodAlias] },
    { environment: 'stage', origins: [] },
    { environment: 'stage', origins: [stage] },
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
