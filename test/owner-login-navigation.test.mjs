import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { readBrowserAsset } from '../src/gui-host/browser-assets.mts';

test('only a newly submitted and confirmed owner login enters the fixed workspace', async () => {
  const script = (await readBrowserAsset('login.mjs')).toString().replace(/export \{\};\s*$/, '');
  const scenario = async (initial, write, readback) => {
    const paths = [],
      calls = [];
    class Control {
      value = '';
      disabled = false;
      hidden = true;
      handlers = {};
      addEventListener(event, handler) {
        this.handlers[event] = handler;
      }
      querySelector() {
        return action;
      }
      focus() {}
    }
    const action = new Control();
    const nodes = Object.fromEntries(
      [
        'login',
        'session',
        'email',
        'email-label',
        'login-help',
        'password',
        'logout',
        'status'
      ].map((id) => [id, new Control()])
    );
    const response = (authenticated) => Response.json({ authenticated });
    runInNewContext(script, {
      document: { getElementById: (id) => nodes[id] },
      HTMLElement: Control,
      HTMLFormElement: Control,
      HTMLInputElement: Control,
      HTMLButtonElement: Control,
      window: { location: { replace: (path) => paths.push(path) } },
      fetch: async (path) => {
        calls.push(path);
        if (calls.length === 1) return response(initial);
        if (path === '/api/auth/sign-in/email') return new Response(null, { status: write });
        return readback;
      }
    });
    await tick();
    assert.deepEqual(paths, [], 'visiting account settings must never redirect');
    assert.equal(nodes.session.hidden, !initial);
    if (write) {
      nodes.password.value = 'fixture';
      await nodes.login.handlers.submit({ preventDefault() {} });
      assert.equal(nodes.password.value, '');
    }
    return { paths, calls, text: nodes.status.textContent };
  };
  await scenario(true);
  const ok = await scenario(false, 200, Response.json({ authenticated: true }));
  assert.deepEqual(ok.paths, ['/']);
  assert.deepEqual(ok.calls, [
    '/api/account/status',
    '/api/auth/sign-in/email',
    '/api/account/status'
  ]);
  for (const reply of [
    Response.json({ authenticated: false }),
    Response.json({ authenticated: 'yes' }),
    new Response(null, { status: 503 })
  ]) {
    const result = await scenario(false, 200, reply);
    assert.deepEqual(result.paths, []);
    assert.equal(result.calls.filter((path) => path === '/api/auth/sign-in/email').length, 1);
    assert.match(result.text, /无法确认登录状态/);
  }
  const rejected = await scenario(false, 401);
  assert.deepEqual(rejected.paths, []);
  assert.deepEqual(rejected.calls, ['/api/account/status', '/api/auth/sign-in/email']);
  assert.match(rejected.text, /核对账号邮箱和密码/);
});
