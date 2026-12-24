import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { readBrowserAsset } from '../src/gui-host/browser-assets.mts';

const browserScript = async (name = 'login') =>
  (await readBrowserAsset(name + '.mjs')).toString().replace(/export \{\};\s*$/, '');

const adjacentEmail =
  '<label for="email">账号邮箱</label>\n' +
  '      <input id="email" type="email" required autocomplete="username" placeholder="name@example.com">';
const nativeRoute = '/api/auth/sign-in/email';
const legacyRoute = '/api/auth/sign-in/password';

// The existing managed proxy's reviewed transform. This is synthetic, not
// a claim that its entire installed transport or an external account was tested.
const legacyScript = (script) =>
  script
    .replace(", email = requireElement('email', HTMLInputElement)", '')
    .replace('{ email: email.value, password: password.value }', '{ password: password.value }')
    .replaceAll(nativeRoute, legacyRoute)
    .replaceAll('email.focus();', 'password.focus();')
    .replaceAll('账号邮箱和密码', '访问密码');

const accountStatus = (authenticated, single = false) => ({
  authenticated,
  ...(single ? { loginMode: 'single-password' } : {})
});

async function scenario(
  script,
  {
    initial,
    write,
    readback,
    controls = 'pair',
    route = nativeRoute,
    logout = false,
    afterLogout = accountStatus(false)
  }
) {
  const paths = [];
  const calls = [];
  const writes = [];
  class Control {
    value = '';
    disabled = false;
    hidden = true;
    handlers = {};
    focused = false;
    addEventListener(event, handler) {
      this.handlers[event] = handler;
    }
    querySelector(selector) {
      if (selector === 'button') return action;
      if (selector === 'label[for="email"]') return nodes['email-label'] ?? null;
      throw Error('unexpected selector');
    }
    focus() {
      this.focused = true;
    }
  }
  const action = new Control();
  const nodes = Object.fromEntries(
    ['login', 'session', 'login-help', 'password', 'logout', 'status'].map((id) => [
      id,
      new Control()
    ])
  );
  if (controls !== 'none' && controls !== 'label-only') nodes.email = new Control();
  if (controls !== 'none' && controls !== 'input-only') nodes['email-label'] = new Control();
  if (nodes.email) {
    nodes.email.value = 'fixture@example.test';
    nodes.email.hidden = false;
    nodes.email.required = true;
  }
  let signedOut = false;
  runInNewContext(script, {
    document: { getElementById: (id) => nodes[id] ?? null },
    HTMLElement: Control,
    HTMLFormElement: Control,
    HTMLInputElement: Control,
    HTMLButtonElement: Control,
    window: { location: { replace: (path) => paths.push(path) } },
    fetch: async (path, options) => {
      calls.push(path);
      if (options?.method === 'POST') writes.push([path, JSON.parse(options.body)]);
      if (calls.length === 1) return Response.json(initial);
      if (path === route) return new Response(null, { status: write });
      if (path === '/api/auth/sign-out') {
        signedOut = true;
        return new Response(null, { status: 200 });
      }
      if (signedOut) return Response.json(afterLogout);
      return readback;
    }
  });
  await tick();
  assert.deepEqual(paths, [], 'visiting account settings must never redirect');
  const initialEmailHidden = nodes.email?.hidden;
  const initialEmailRequired = nodes.email?.required;
  if (write) {
    nodes.password.value = 'fixture';
    await nodes.login.handlers.submit({ preventDefault() {} });
    if (writes.length) assert.equal(nodes.password.value, '');
  }
  if (logout) await nodes.logout.handlers.click();
  return {
    paths,
    calls,
    writes,
    text: nodes.status.textContent,
    sessionHidden: nodes.session.hidden,
    passwordFocused: nodes.password.focused,
    initialEmailHidden,
    initialEmailRequired
  };
}

test('only a newly submitted and confirmed owner login enters the fixed workspace', async () => {
  const script = await browserScript();
  const active = await scenario(script, { initial: accountStatus(true) });
  assert.equal(active.sessionHidden, false);
  const ok = await scenario(script, {
    initial: accountStatus(false),
    write: 200,
    readback: Response.json(accountStatus(true))
  });
  assert.deepEqual(ok.paths, ['/']);
  assert.deepEqual(ok.calls, ['/api/account/status', nativeRoute, '/api/account/status']);
  assert.deepEqual(ok.writes, [
    [nativeRoute, { email: 'fixture@example.test', password: 'fixture' }]
  ]);
  assert.equal(ok.initialEmailHidden, false);
  assert.equal(ok.initialEmailRequired, true);
  for (const reply of [
    Response.json(accountStatus(false)),
    Response.json({ authenticated: 'yes' }),
    new Response(null, { status: 503 })
  ]) {
    const result = await scenario(script, {
      initial: accountStatus(false),
      write: 200,
      readback: reply
    });
    assert.deepEqual(result.paths, []);
    assert.equal(result.calls.filter((path) => path === nativeRoute).length, 1);
    assert.match(result.text, /无法确认登录状态/);
  }
  const rejected = await scenario(script, { initial: accountStatus(false), write: 401 });
  assert.deepEqual(rejected.paths, []);
  assert.deepEqual(rejected.calls, ['/api/account/status', nativeRoute]);
  assert.match(rejected.text, /核对账号邮箱和密码/);
});

test('native password and legacy transform each submit once and sign out', async () => {
  const legacy = await browserScript();
  const native = await browserScript('login-native');
  const html = await readFile(new URL('../src/account-ui/login.html', import.meta.url), 'utf8');
  assert.equal(html.split(adjacentEmail).length, 2);
  const transformed = html.replace(adjacentEmail, '');
  assert.ok(!transformed.includes('id="email"'));
  assert.ok(!transformed.includes('for="email"'));
  for (const [input, route, controls, single] of [
    [native, nativeRoute, 'pair', true],
    [legacyScript(legacy), legacyRoute, 'none', false]
  ]) {
    const status = (authenticated) => accountStatus(authenticated, single);
    const result = await scenario(input, {
      initial: status(false),
      write: 200,
      readback: Response.json(status(true)),
      route,
      controls,
      logout: true,
      afterLogout: status(false)
    });
    assert.deepEqual(result.paths, ['/']);
    assert.deepEqual(result.writes, [
      [route, { password: 'fixture' }],
      ['/api/auth/sign-out', {}]
    ]);
    assert.equal(result.sessionHidden, true);
    assert.equal(result.passwordFocused, true);
    if (single) {
      assert.equal(result.initialEmailHidden, true);
      assert.equal(result.initialEmailRequired, false);
    }
    for (const code of [401, 429, 503]) {
      const rejected = await scenario(input, {
        initial: status(false),
        write: code,
        route,
        controls
      });
      assert.deepEqual(rejected.paths, []);
      assert.deepEqual(rejected.writes, [[route, { password: 'fixture' }]]);
      if (code === 401) {
        assert.match(rejected.text, single ? /核对密码/ : /访问密码/);
        assert.doesNotMatch(rejected.text, /邮箱/);
      }
      if (code === 429) assert.match(rejected.text, /过于频繁/);
      if (code === 503) assert.match(rejected.text, /无法确认登录状态/);
    }
  }
});

test('native mode refuses missing controls, a legacy rewrite or unknown status', async () => {
  const script = await browserScript('login-native');
  for (const [input, controls] of [
    [script, 'none'],
    [script, 'label-only'],
    [script, 'input-only'],
    [legacyScript(script), 'pair']
  ])
    await assert.rejects(
      scenario(input, { initial: accountStatus(false, true), controls }),
      /登录页结构不完整/
    );

  for (const initial of [accountStatus(false), { authenticated: false, loginMode: 'unknown' }]) {
    const result = await scenario(script, { initial, write: 200 });
    assert.deepEqual(result.paths, []);
    assert.deepEqual(result.writes, []);
    assert.deepEqual(result.calls, ['/api/account/status']);
    assert.match(result.text, /无法确认登录状态/);
  }
});
