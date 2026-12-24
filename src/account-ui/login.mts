function requireElement<T extends HTMLElement>(id: string, elementType: { new (): T }): T {
  const element = document.getElementById(id);
  if (!(element instanceof elementType)) throw Error('登录页结构不完整。');
  return element;
}
const form = requireElement('login', HTMLFormElement),
  scope = requireElement('session', HTMLElement),
  status = requireElement('status', HTMLElement),
  help = requireElement('login-help', HTMLElement),
  password = requireElement('password', HTMLInputElement),
  logout = requireElement('logout', HTMLButtonElement);
const login = form.querySelector('button');
if (!login) throw Error('登录页结构不完整。');

// The existing managed password proxy removes the entire reviewed adjacent
// email control pair and rewrites this one sign-in route. Native pages always
// retain the pair, even when the explicit single-password status hides it.
// Never infer password-only sign-in from malformed markup or retry another route.
const signInRoute: string = '/api/auth/sign-in/email';
const legacyProxy = signInRoute === '/api/auth/sign-in/password';
const emailControl = document.getElementById('email');
const emailLabelControl = form.querySelector('label[for="email"]');
if (
  legacyProxy
    ? emailControl !== null || emailLabelControl !== null
    : !(emailControl instanceof HTMLInputElement) || !(emailLabelControl instanceof HTMLElement)
)
  throw Error('登录页结构不完整。');
const email = emailControl instanceof HTMLInputElement ? emailControl : null;
const emailLabel = emailLabelControl instanceof HTMLElement ? emailLabelControl : null;
class LoginNotice extends Error {
  readonly checkCredentials: boolean;
  constructor(text: string, checkCredentials = false) {
    super(text);
    this.checkCredentials = checkCredentials;
  }
}
const statusUnknown = '暂时无法确认登录状态。请检查网络后刷新页面。';
const message = (error: unknown) => (error instanceof LoginNotice ? error.message : statusUnknown);

let singlePassword = false;
let modeVerified = false;

async function refresh() {
  modeVerified = false;
  const response = await fetch('/api/account/status');
  if (!response.ok) throw new LoginNotice(statusUnknown);
  const value: unknown = await response.json();
  if (
    !value ||
    typeof value !== 'object' ||
    !('authenticated' in value) ||
    typeof value.authenticated !== 'boolean'
  )
    throw new LoginNotice(statusUnknown);
  let nativePassword = false;
  if ('loginMode' in value) {
    if (value.loginMode !== 'single-password' || legacyProxy) throw new LoginNotice(statusUnknown);
    nativePassword = true;
  }
  singlePassword = legacyProxy || nativePassword;
  if (email && emailLabel) {
    email.hidden = emailLabel.hidden = email.disabled = singlePassword;
    email.required = !singlePassword;
    if (singlePassword) email.value = '';
  }
  modeVerified = true;
  help.textContent = singlePassword
    ? '输入密码，继续你的研究与财富规划。'
    : '使用已经开通的账号登录，继续你的研究与财富规划。';
  form.hidden = value.authenticated;
  scope.hidden = !value.authenticated;
  return value.authenticated;
}
async function submit(path: string, body: object) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (response.ok) return;
  if (response.status === 429) throw new LoginNotice('请求过于频繁，请稍后再试。');
  // The same guidance covers all rejected credentials and account states.
  // Never expose the authentication provider's response or guess which field failed.
  if (path === signInRoute && response.status === 401)
    throw new LoginNotice(
      singlePassword
        ? '登录操作未完成。请核对密码，再试一次。'
        : '登录操作未完成。请核对账号邮箱和密码，再试一次。',
      true
    );
  throw new LoginNotice(statusUnknown);
}
const stillAtAction = (...controls: HTMLElement[]) =>
  !document.activeElement ||
  document.activeElement === document.body ||
  controls.some((control) => control === document.activeElement);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (login.disabled || !modeVerified) return;
  login.disabled = true;
  status.textContent = '';
  try {
    const body: { password: string; email?: string } = { password: password.value };
    if (!singlePassword) {
      if (!email) throw new LoginNotice(statusUnknown);
      body.email = email.value;
    }
    await submit(signInRoute, body);
    if (!(await refresh())) throw new LoginNotice(statusUnknown);
    // Only this explicit sign-in enters the workspace. Opening the account page
    // with a current session still lets the owner manage it or sign out.
    window.location.replace('/');
  } catch (error) {
    status.textContent = message(error);
    if (error instanceof LoginNotice && error.checkCredentials && stillAtAction(login, password))
      password.focus();
  } finally {
    password.value = '';
    login.disabled = false;
  }
});
logout.addEventListener('click', async () => {
  if (logout.disabled) return;
  logout.disabled = true;
  status.textContent = '';
  try {
    await submit('/api/auth/sign-out', {});
    await refresh();
    if (!form.hidden && stillAtAction(logout)) (singlePassword ? password : email)?.focus();
  } catch (error) {
    status.textContent = message(error);
  } finally {
    logout.disabled = false;
  }
});
refresh().catch((error: unknown) => {
  status.textContent = message(error);
});
