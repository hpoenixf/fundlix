import { readBrowserAsset } from '../gui-host/browser-assets.mts';
import { accountOriginPolicy } from '../gui-host/origin-policy.mts';
export { canonicalAccountOrigin } from '../gui-host/origin-policy.mts';
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse
} from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export interface AccountSession {
  user: { id: string };
}

export interface AccountAuth {
  handler(request: Request): Promise<Response>;
  getSession(headers: Headers): Promise<AccountSession | null>;
}

export interface AccountWorkspace {
  handle(req: IncomingMessage, res: ServerResponse): Promise<unknown>;
  close(): Promise<void>;
}

export const MAX_ACCOUNT_WORKSPACES = 16;

export interface AccountSiteOptions {
  origin: string;
  originAliases?: readonly string[];
  auth: AccountAuth;
  port?: number;
  // Private, server-resolved address of the sole configured credential account.
  singleAccountEmail?: string;
  // Trusted composition supplies already-mounted Workspaces indexed by the
  // account subject hash. HTTP never creates, migrates, or chooses a store.
  preparedWorkspaces: ReadonlyMap<string, AccountWorkspace>;
  // Trusted Stage composition only; never derived from an HTTP identity hint.
  operatorOwner?: string;
  familyReview?: (actor: string, request: unknown) => Promise<unknown>;
}

type AuthAction = 'sign-in' | 'sign-out';
type ReplyOptions = { method?: string; headers?: OutgoingHttpHeaders };

function hasHttpError(value: unknown): value is { status: number; code: string } {
  return (
    !!value &&
    typeof value === 'object' &&
    'status' in value &&
    typeof value.status === 'number' &&
    'code' in value &&
    typeof value.code === 'string'
  );
}
const cleanHeaders = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  'cross-origin-resource-policy': 'same-origin'
};
// Only the account router writes this map after real session selection. A
// request header, loopback caller or other mounted principal cannot mint it.
const selectedAccountRequests = new WeakMap<
  IncomingMessage,
  {
    subject: string;
    origin: string;
    current: () => Promise<boolean>;
  }
>();
export function accountRequestSession(req: IncomingMessage, expectedSubject: string) {
  const selected = selectedAccountRequests.get(req);
  return selected?.subject === accountProjectBasename(expectedSubject)
    ? selected.current
    : undefined;
}
// Same sealed request binding as the existing account-session projection.
export function accountRequestOrigin(req: IncomingMessage, expectedSubject: string) {
  const selected = selectedAccountRequests.get(req);
  return selected?.subject === accountProjectBasename(expectedSubject)
    ? selected.origin
    : undefined;
}
const SESSION_COOKIE = '__Secure-open-etf-account.session_token';
const allowedAuth = new Map<string, AuthAction>([
  ['/api/auth/sign-in/email', 'sign-in'],
  ['/api/auth/sign-out', 'sign-out']
]);
const identityHint =
  /^(?:x-(?:open-|agent-|verified-)?(?:user-id|tenant-id|scope-id|identity|scope)|authorization)$/i;
const identityQuery = new Set([
  'userId',
  'tenantId',
  'scopeId',
  'scope',
  'verifiedIdentity',
  'projectDir'
]);
const err = (status: number, code: string) => Object.assign(new Error(code), { status, code });

export function accountProjectBasename(subject: string) {
  if (typeof subject !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(subject))
    throw err(503, 'ACCOUNT_SUBJECT_UNAVAILABLE');
  return (
    'u-' + createHash('sha256').update('open-etf-account-project@1\0').update(subject).digest('hex')
  );
}
function json(
  res: ServerResponse,
  status: number,
  value: unknown,
  { method = 'GET', headers = {} }: ReplyOptions = {}
) {
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    ...cleanHeaders,
    'content-type': 'application/json; charset=utf-8',
    'content-length': bytes.length,
    ...headers
  });
  res.end(method === 'HEAD' ? undefined : bytes);
}
function checkRequest(req: IncomingMessage, canonical: URL) {
  // The shared origin policy already established exact Host and Origin.
  const memoryEdit =
    (req.method === 'PATCH' || req.method === 'DELETE') &&
    /^\/api\/owner\/memories\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(req.url ?? '');
  if (!req.method || (!memoryEdit && !['GET', 'HEAD', 'POST'].includes(req.method)))
    throw err(405, 'ACCOUNT_METHOD');
  if (
    (req.method === 'POST' || memoryEdit) &&
    (req.headers.origin !== canonical.origin || req.headers['sec-fetch-site'] === 'cross-site')
  )
    throw err(403, 'ACCOUNT_ORIGIN_REQUIRED');
  // Reject absolute-form, backslash canonicalization, encoded or dot paths
  // before authorization dispatch. Routing accepts no client identity hint.
  if (
    typeof req.url !== 'string' ||
    !req.url.startsWith('/') ||
    req.url.startsWith('//') ||
    /[\\%\0]/.test(req.url.split('?')[0]) ||
    req.url
      .split('?')[0]
      .split('/')
      .some((part) => part === '.' || part === '..')
  )
    throw err(400, 'ACCOUNT_PATH');
  const url = new URL(req.url, canonical);
  if (
    Object.keys(req.headers).some((k) => identityHint.test(k)) ||
    [...url.searchParams.keys()].some((k) => identityQuery.has(k))
  )
    throw err(400, 'ACCOUNT_IDENTITY_OVERRIDE');
  return url;
}
async function readJson(req: IncomingMessage, limit: number) {
  if (
    req.headers['content-type']?.split(';')[0] !== 'application/json' ||
    req.headers['content-encoding'] !== undefined
  )
    throw err(415, 'ACCOUNT_JSON_REQUIRED');
  if (Number(req.headers['content-length']) > limit) throw err(413, 'ACCOUNT_INPUT_LIMIT');
  const pieces: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw err(413, 'ACCOUNT_INPUT_LIMIT');
    pieces.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pieces)));
  } catch {
    throw err(400, 'ACCOUNT_INPUT');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw err(400, 'ACCOUNT_INPUT');
  return value;
}
async function authBody(req: IncomingMessage, action: AuthAction, singleAccountEmail?: string) {
  const value = await readJson(req, 4096);
  const keys = Object.keys(value).sort().join(',');
  if (action === 'sign-out') {
    if (keys !== '') throw err(400, 'ACCOUNT_INPUT');
    return '{}';
  }
  if (
    (singleAccountEmail !== undefined
      ? keys !== 'password'
      : keys !== 'email,password' ||
        !('email' in value) ||
        typeof value.email !== 'string' ||
        !value.email ||
        value.email.length > 254) ||
    !('password' in value) ||
    typeof value.password !== 'string' ||
    !value.password ||
    value.password.length > 128
  )
    throw err(400, 'ACCOUNT_INPUT');
  return JSON.stringify({
    email: singleAccountEmail ?? ('email' in value ? value.email : undefined),
    password: value.password,
    rememberMe: false
  });
}
function authHeaders(req: IncomingMessage, canonical: URL) {
  const headers = new Headers({
    origin: canonical.origin,
    'content-type': 'application/json',
    'x-open-account-ip': '127.0.0.1'
  });
  if (typeof req.headers['sec-fetch-site'] === 'string')
    headers.set('sec-fetch-site', req.headers['sec-fetch-site']);
  // Do not trust forwarded client IP from peer. A distinct local admission
  // gate can later populate per-IP rate limits from a verified proxy boundary.
  return headers;
}
function sessionHeaders(req: IncomingMessage) {
  const values =
    typeof req.headers.cookie === 'string'
      ? req.headers.cookie
          .split(';')
          .map((v) => v.trim())
          .filter((v) => v.startsWith(SESSION_COOKIE + '='))
      : [];
  if (values.length > 1) throw err(400, 'ACCOUNT_COOKIE_AMBIGUOUS');
  return new Headers(values.length === 1 ? { cookie: values[0] } : {});
}
function verifyCookieAttributes(cookies: readonly string[]) {
  for (const cookie of cookies)
    if (
      !/;\s*Secure(?:;|$)/i.test(cookie) ||
      !/;\s*HttpOnly(?:;|$)/i.test(cookie) ||
      !/;\s*SameSite=Strict(?:;|$)/i.test(cookie) ||
      !/;\s*Path=\/(?:;|$)/i.test(cookie) ||
      /;\s*Domain=/i.test(cookie)
    )
      throw err(503, 'ACCOUNT_COOKIE_POLICY');
}
const loginAssets = new Map<string, [string, string]>([
  ['/account/login', ['login.html', 'text/html']],
  ['/account/', ['login.html', 'text/html']],
  ['/account', ['login.html', 'text/html']],
  ['/account/login.mjs', ['login.mjs', 'text/javascript']],
  ['/account/login.css', ['login.css', 'text/css']]
]);
export async function startAccountSite(options: AccountSiteOptions) {
  const policy = accountOriginPolicy(options?.origin, options?.originAliases);
  const canonical = policy.canonical;
  const {
    auth,
    port = 0,
    preparedWorkspaces,
    familyReview,
    operatorOwner,
    singleAccountEmail
  } = options;
  if (
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !auth ||
    typeof auth.handler !== 'function' ||
    typeof auth.getSession !== 'function' ||
    !preparedWorkspaces ||
    !Number.isInteger(preparedWorkspaces.size) ||
    preparedWorkspaces.size < 1 ||
    preparedWorkspaces.size > MAX_ACCOUNT_WORKSPACES ||
    (singleAccountEmail !== undefined &&
      (preparedWorkspaces.size !== 1 ||
        typeof singleAccountEmail !== 'string' ||
        !singleAccountEmail ||
        singleAccountEmail.length > 254)) ||
    typeof preparedWorkspaces[Symbol.iterator] !== 'function'
  )
    throw err(400, 'ACCOUNT_SITE_CONFIG');
  // Snapshot the trusted composition so later caller mutation cannot change
  // the set of subjects allowed to use this listener.
  const bySubject = new Map<string, AccountWorkspace>();
  for (const [key, bound] of preparedWorkspaces) {
    if (
      typeof key !== 'string' ||
      !/^u-[a-f0-9]{64}$/.test(key) ||
      typeof bound?.handle !== 'function' ||
      typeof bound?.close !== 'function' ||
      bySubject.has(key) ||
      bySubject.size >= MAX_ACCOUNT_WORKSPACES
    )
      throw err(400, 'ACCOUNT_SITE_CONFIG');
    bySubject.set(key, bound);
  }
  if (
    bySubject.size !== preparedWorkspaces.size ||
    (operatorOwner !== undefined && !bySubject.has(operatorOwner))
  )
    throw err(400, 'ACCOUNT_SITE_CONFIG');
  const assets = new Map<string, [Buffer, string]>();
  // The default presentation is the immutable previously released one while
  // existing managed installations still use its password proxy. Only the
  // already validated native Owner mode chooses the new internal assets.
  // Keep the public paths, auth handler, session and transport checks unchanged.
  for (const [route, [file, type]] of loginAssets) {
    const selected =
      singleAccountEmail === undefined ? file : file.replace('login.', 'login-native.');
    assets.set(route, [
      await (selected.endsWith('.mjs')
        ? readBrowserAsset(selected)
        : readFile(new URL('../account-ui/' + selected, import.meta.url))),
      type
    ]);
  }
  let closing: Promise<void> | undefined;
  async function handle(req: IncomingMessage, res: ServerResponse) {
    try {
      if (closing) throw err(503, 'ACCOUNT_SITE_CLOSING');
      const requestOrigin = policy.select(req);
      const url = checkRequest(req, requestOrigin);
      const operatorProbe = url.pathname === '/api/account/operator-authorization';
      if (
        operatorProbe &&
        (requestOrigin.origin !== canonical.origin ||
          req.method !== 'GET' ||
          req.url !== '/api/account/operator-authorization' ||
          req.headers['sec-fetch-site'] === 'cross-site' ||
          req.headers['sec-fetch-site'] === 'same-site')
      )
        throw err(403, 'ACCOUNT_OPERATOR_REQUIRED');
      const asset = assets.get(url.pathname);
      if (asset && req.method !== 'POST' && !url.search) {
        const [bytes, type] = asset;
        res.writeHead(200, {
          ...cleanHeaders,
          'content-type': type + '; charset=utf-8',
          'content-length': bytes.length
        });
        res.end(req.method === 'HEAD' ? undefined : bytes);
        return;
      }
      const action = allowedAuth.get(url.pathname);
      if (action && req.method === 'POST' && !url.search) {
        const chosen = sessionHeaders(req);
        const headers = authHeaders(req, canonical);
        headers.delete('cookie');
        const presented = chosen.get('cookie');
        if (presented !== null) headers.set('cookie', presented);
        const response = await auth.handler(
          // The external exact Host/Origin was checked above. Auth remains the
          // existing primary internal authority; this is an in-process fixed
          // route, not a proxy/header rewrite or an external redirect.
          new Request(new URL(url.pathname, canonical), {
            method: 'POST',
            headers,
            body: await authBody(req, action, singleAccountEmail)
          })
        );
        const cookies = response.headers.getSetCookie();
        const issued = cookies.find((c) => c.startsWith(SESSION_COOKIE + '='));
        verifyCookieAttributes(cookies);
        if (!response.ok) {
          throw err(
            response.status === 429 ? 429 : 401,
            response.status === 429 ? 'ACCOUNT_THROTTLED' : 'ACCOUNT_SIGN_IN_FAILED'
          );
        }
        if (!issued) throw err(503, 'ACCOUNT_COOKIE_POLICY');
        // Never expose the library's session token, error details, profile or
        // redirect values to JavaScript; return only status and secured cookie.
        if (action === 'sign-in') {
          const signed = issued.split(';')[0];
          let fresh;
          try {
            fresh = await auth.getSession(new Headers({ cookie: signed }));
          } catch {
            throw err(503, 'ACCOUNT_SESSION_UNAVAILABLE');
          }
          if (!fresh?.user?.id) throw err(503, 'ACCOUNT_SESSION_UNAVAILABLE');
          if (!bySubject.has(accountProjectBasename(fresh.user.id)))
            throw err(401, 'ACCOUNT_SIGN_IN_FAILED');
        }
        if (action === 'sign-out') {
          // Upstream can return success after logging a delete error. Confirm
          // the exact previously presented cookie no longer resolves on disk.
          let old;
          try {
            old = await auth.getSession(chosen);
          } catch {
            throw err(503, 'ACCOUNT_REVOCATION_UNVERIFIED');
          }
          if (old?.user?.id) throw err(503, 'ACCOUNT_REVOCATION_UNVERIFIED');
        }
        json(
          res,
          200,
          { status: action === 'sign-in' ? 'signed-in' : 'signed-out' },
          { method: req.method, headers: { 'set-cookie': cookies } }
        );
        return;
      }
      if (url.pathname.startsWith('/api/auth/') || url.pathname === '/api/auth')
        throw err(404, 'ACCOUNT_AUTH_ROUTE_DISABLED');
      const chosen = sessionHeaders(req);
      let session;
      try {
        session = await auth.getSession(chosen);
      } catch {
        throw err(503, 'ACCOUNT_SESSION_UNAVAILABLE');
      }
      const subject = session?.user?.id ? accountProjectBasename(session.user.id) : undefined;
      const selected = subject ? bySubject.get(subject) : undefined;
      // An auth-proxy probe must never treat the public status endpoint's
      // 200/authenticated:false response as permission. Only 204 grants access.
      if (operatorProbe) {
        if (!chosen.has('cookie') || !selected) throw err(401, 'ACCOUNT_REQUIRED');
        if (closing) throw err(503, 'ACCOUNT_SITE_CLOSING');
        if (!operatorOwner || subject !== operatorOwner)
          throw err(403, 'ACCOUNT_OPERATOR_REQUIRED');
        res.writeHead(204, cleanHeaders);
        res.end();
        return;
      }
      if (url.pathname === '/api/account/status' && req.method === 'GET' && !url.search) {
        json(res, 200, {
          authenticated: !!selected,
          ...(singleAccountEmail !== undefined ? { loginMode: 'single-password' } : {})
        });
        return;
      }
      if (!selected) {
        if (req.method !== 'POST' && url.pathname === '/' && !url.search) {
          res.writeHead(303, { ...cleanHeaders, location: '/account/login' });
          res.end();
          return;
        }
        throw err(401, 'ACCOUNT_REQUIRED');
      }
      if (closing) throw err(503, 'ACCOUNT_SITE_CLOSING');
      if (url.pathname === '/api/account/family-review') {
        if (!familyReview || !session || req.method !== 'POST' || url.search)
          throw err(404, 'NOT_FOUND');
        const request = await readJson(req, 128 * 1024);
        try {
          const result = await familyReview(accountProjectBasename(session.user.id), request);
          json(res, 200, result);
          return;
        } catch {
          throw err(403, 'FAMILY_REVIEW_UNAVAILABLE');
        }
      }
      if (!subject) throw err(401, 'ACCOUNT_REQUIRED');
      selectedAccountRequests.set(req, {
        subject,
        origin: requestOrigin.origin,
        current: async () => {
          try {
            if (closing || !chosen.has('cookie')) return false;
            const latest = await auth.getSession(chosen);
            return (
              !closing &&
              !!latest?.user?.id &&
              accountProjectBasename(latest.user.id) === subject &&
              bySubject.get(subject) === selected
            );
          } catch {
            return false;
          }
        }
      });
      try {
        return await selected.handle(req, res);
      } finally {
        selectedAccountRequests.delete(req);
      }
    } catch (e) {
      if (!res.headersSent && !res.destroyed) {
        const known = hasHttpError(e);
        json(
          res,
          known ? e.status : 503,
          { error: known ? e.code : 'ACCOUNT_SERVICE_UNAVAILABLE' },
          { method: req.method }
        );
      } else if (!res.writableEnded) res.destroy();
    }
  }
  const server = createServer({ maxHeaderSize: 8192 }, handle);
  server.requestTimeout = 10000;
  server.headersTimeout = 8000;
  server.keepAliveTimeout = 5000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw err(503, 'ACCOUNT_SERVICE_UNAVAILABLE');
  return Object.freeze({
    port: address.port,
    origin: canonical.origin,
    async close() {
      if (!closing) {
        // Stop admission first; let completion release exactly the selected workspaces.
        const stopped = new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve()))
        );
        closing = Promise.all([
          stopped,
          ...[...bySubject.values()].map((workspace) =>
            Promise.resolve().then(() => workspace.close())
          )
        ]).then(() => undefined);
      }
      await closing;
    }
  });
}
