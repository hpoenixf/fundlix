import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareScheduledSmtp } from '../src/schedule/smtp.mts';

const key = 'f'.repeat(64);
const worker = fileURLToPath(new URL('../src/scheduled-smtp-worker.py', import.meta.url));
const fixture = {
  ETF_SCHEDULED_SMTP_ENABLED: '1',
  ETF_SCHEDULED_SMTP_PROFILE: 'resend-smtp',
  ETF_SCHEDULED_SMTP_HOST: 'smtp.resend.com',
  ETF_SCHEDULED_SMTP_TLS: 'implicit',
  ETF_SCHEDULED_SMTP_USER: 'resend',
  ETF_SCHEDULED_SMTP_PASSWORD: 'synthetic-only',
  ETF_SCHEDULED_SMTP_FROM: 'sender@example.invalid',
  ETF_SCHEDULED_SMTP_VERIFIED_TO: 'owner@example.invalid',
  ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: 'fixture-verified'
};

test('explicit Resend profile is gated to official TLS route and emits header on first DATA only for that profile', () => {
  assert.throws(() => prepareScheduledSmtp({ ...fixture, ETF_SCHEDULED_SMTP_HOST: 'localhost' }), {
    code: 'SCHEDULED_SMTP_CONFIG_INVALID'
  });
  assert.throws(() => prepareScheduledSmtp({ ...fixture, ETF_SCHEDULED_SMTP_PORT: '2525' }), {
    code: 'SCHEDULED_SMTP_CONFIG_INVALID'
  });
  assert.ok(prepareScheduledSmtp(fixture));
  // Execute the real Python MIME worker with the SMTP socket boundary replaced
  // by a pure standard-library test double. No Resend DNS or socket is used.
  const code = `
import importlib.util, io, json, os, sys
spec = importlib.util.spec_from_file_location("worker", sys.argv[1])
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
class Fixture:
    def __init__(self, *args, **kwargs): pass
    def ehlo(self): pass
    def login(self, user, password): assert user == "resend" and password == "synthetic-only"
    def mail(self, *args): return (250,b'fixture')
    def rcpt(self, *args): return (250,b'fixture')
    def data(self, body): self.__class__.message=body.decode("utf-8"); return (250,b'fixture')
    def close(self): pass
worker.smtplib.SMTP_SSL = Fixture
os.environ.update(SMTP_PROFILE=sys.argv[2],SMTP_HOST="smtp.resend.com",SMTP_PORT="465",SMTP_TLS="implicit",
    SMTP_USER="resend",SMTP_FROM="sender@example.invalid")
sys.stdin = io.TextIOWrapper(io.BytesIO(json.dumps(["synthetic-only",dict(to="owner@example.invalid",subject="Fixture",text="Body",idempotencyKey=sys.argv[3])]).encode()))
print(json.dumps(dict(status=worker.run(),message=Fixture.message)))
`;
  const result = (profile) =>
    JSON.parse(
      execFileSync('/usr/bin/python3', ['-B', '-I', '-c', code, worker, profile, key], {
        env: {},
        encoding: 'utf8'
      })
    );
  const resale = result('resend-smtp'),
    generic = result('generic-smtp');
  assert.equal(resale.status, 'accepted');
  assert.ok(resale.message.includes('Resend-Idempotency-Key: ' + key));
  assert.ok(generic.message.includes('Message-ID: <' + key + '@example.invalid>'));
  assert.doesNotMatch(generic.message, /Resend-Idempotency-Key/);
});

test('Worker copy uses the full-report primary and only approved Watch IDs', async () => {
  const { prepareBriefCopy } = await import('../src/schedule/smtp.mts');
  const { prepareFullWatchEmail } = await import('../src/schedule/report-email.mts');
  const full = prepareFullWatchEmail({
    recipient: prepareScheduledSmtp(fixture).resolveDestination(),
    origin: 'https://owner.example.test'
  });
  const watchId = 'w' + '1'.repeat(24);
  const config = { address: 'copy@example.invalid', confirmedAtMs: 1000, watchIds: [watchId] };
  const make = (changes) =>
    prepareBriefCopy(
      { ...fixture, ETF_DAILY_WATCH_EMAIL_COPY: JSON.stringify({ ...config, ...changes }) },
      full
    );
  const policy = make({});
  assert.equal(await policy.resolveConfirmedCopy({ watchId: 'other' }), null);
  const grant = await policy.resolveConfirmedCopy({ watchId });
  assert.deepEqual(grant.primary, full.destination);
  assert.equal(grant.destination.address, config.address);
  assert.equal(grant.confirmedAtMs, 1000);
  assert.deepEqual(await policy.transport({ to: grant.primary.address }), {
    status: 'not-dispatched'
  });
  for (const change of [
    { address: 'OWNER@example.invalid' },
    { address: 'x@example.test\nBcc: y@example.test' },
    { watchIds: [] },
    { watchIds: [watchId, watchId] },
    { confirmedAtMs: 0 },
    { extra: true }
  ])
    assert.throws(() => make(change), { code: 'SCHEDULED_SMTP_CONFIG_INVALID' });
});
