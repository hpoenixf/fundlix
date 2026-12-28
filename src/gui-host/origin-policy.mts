import type { IncomingMessage } from 'node:http';

const badOrigin = () =>
  Object.assign(new Error('ACCOUNT_ORIGIN_CONFIG'), { status: 400, code: 'ACCOUNT_ORIGIN_CONFIG' });
const forbidden = () =>
  Object.assign(new Error('ACCOUNT_ORIGIN_REQUIRED'), {
    status: 403,
    code: 'ACCOUNT_ORIGIN_REQUIRED'
  });

export function canonicalAccountOrigin(value: string) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw badOrigin();
  }
  if (
    url.protocol !== 'https:' ||
    url.origin !== value ||
    !url.hostname ||
    url.hostname.includes('*') ||
    url.username ||
    url.password ||
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw badOrigin();
  return url;
}

// Only trusted server composition supplies explicit origins, never a forwarded
// header, request body, wildcard, suffix match or another environment's policy.
export function accountOriginPolicy(primary: string, aliases: readonly string[] = []) {
  if (!Array.isArray(aliases) || aliases.some((value) => typeof value !== 'string'))
    throw badOrigin();
  const canonical = canonicalAccountOrigin(primary);
  const byHost = new Map<string, string>();
  const hostnames = new Set<string>();
  for (const value of [primary, ...aliases]) {
    const origin = canonicalAccountOrigin(value);
    // Browser cookies are host-only, not port-isolated. Distinct configured
    // origins must also have distinct hostnames. Request matching stays exact.
    if (hostnames.has(origin.hostname)) throw badOrigin();
    hostnames.add(origin.hostname);
    byHost.set(origin.host, origin.origin);
  }
  const origins = Object.freeze([...byHost.values()]);
  return Object.freeze({
    canonical,
    origins,
    select(req: IncomingMessage) {
      const count = (name: string) =>
        req.rawHeaders.reduce(
          (n, value, index) => n + Number(index % 2 === 0 && value.toLowerCase() === name),
          0
        );
      const originCount = count('origin');
      if (count('host') !== 1 || originCount > 1 || typeof req.headers.host !== 'string')
        throw forbidden();
      const selected = byHost.get(req.headers.host);
      if (!selected || (originCount === 1 && req.headers.origin !== selected)) throw forbidden();
      return new URL(selected);
    }
  });
}

export type AccountOriginAliases = Readonly<{
  environment: 'stage' | 'production';
  origins: readonly string[];
}>;

// The existing owner composition binds the environment independently. This
// configuration cannot name a different environment or create a new owner.
export function configuredAccountOriginAliases(
  primary: string,
  value: unknown,
  environment: 'stage' | 'production' | undefined
): AccountOriginAliases {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).sort().join(',') !== 'environment,origins' ||
    (environment !== 'stage' && environment !== 'production')
  )
    throw badOrigin();
  const { environment: declared, origins } = value as {
    environment?: unknown;
    origins?: unknown;
  };
  if (declared !== environment || !Array.isArray(origins) || origins.length === 0)
    throw badOrigin();
  const policy = accountOriginPolicy(primary, origins);
  return Object.freeze({ environment, origins: Object.freeze(policy.origins.slice(1)) });
}

// GUI mount authority is the intersection of the configured exact host and
// the account router's authenticated in-process request binding.
export function selectMountedAccountOrigin(
  policy: ReturnType<typeof accountOriginPolicy>,
  req: IncomingMessage,
  sealed: string | undefined
) {
  const selected = policy.select(req).origin;
  if (!sealed || sealed !== selected) throw forbidden();
  return selected;
}
