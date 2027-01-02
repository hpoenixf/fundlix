import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, lstat, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import {
  createResearchProject,
  dailyWatchConfigVersion,
  inspectResearchProject
} from '../src/research-project/project.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-host/server.mts';
import { seedExistingPostgresDailyHistory } from './fixtures/existing-postgres-daily-history.mjs';
import {
  dailyScope,
  dailyTransaction,
  openPostgresDailyWatch
} from '../src/gui-host/daily-postgres.mts';
import { initializeEmptyDaily } from '../src/gui-host/migrate-daily.mts';
import { acquirePostgresScheduledWorker } from '../src/postgres/scheduled-worker.mts';
import { POSTGRES_SCOPE_LOCK, postgresScopeLockKey } from '../src/postgres/owner-scope.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const limits = { skip: !connectionString && 'requires disposable PostgreSQL', timeout: 45000 };
const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder', ETF_GUI_DAILY_AUTORUN: '0' };
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const start = Date.parse('2027-02-04T08:50:00+08:00');
const at = start + 600000;
const question = { question: 'Synthetic daily report', localTime: '09:00', enabled: true };
const exec = promisify(execFile);
const read = async (web) => {
  const response = await fetch(web.origin + '/api/daily-watch');
  assert.equal(response.status, 200);
  return response.json();
};

test(
  'scheduled Watch grants preserve a once-only research claim across cold workers',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t);
    const db = {
      workspace: (await inspectResearchProject({ projectDir })).projectId,
      connectionString
    };
    await initializeEmptyDaily(projectDir);
    let now = start;
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
    const web = await open();
    const configVersion = 'fixture-config';
    const route = { route: 'responses/fixture', model: 'fixture/one' };
    const dayMs = 86_400_000;
    const digest = 'fixture-digest';
    await web.digest.save({ enabled: true, localTime: '09:30' }, digest);
    const watch = await web.save(question, undefined, { configVersion });
    const approval = {
      grantId: 'fixture-grant-one',
      startsAtMs: start + 60_000,
      expiresAtMs: start + 3 * dayMs,
      maxCalls: 2
    };
    const expected = await web.scheduledGrantStatus(watch.id);
    assert.equal(expected.activeGrantId, null);
    assert.equal(
      await web.updateScheduledGrant(watch.id, route, configVersion, expected, approval, 2),
      approval.grantId
    );
    await assert.rejects(
      web.updateScheduledGrant(watch.id, route, configVersion, expected, approval, 2),
      /DAILY_SCHEDULED_GRANT_CHANGED/
    );

    now = at;
    assert.equal(await web.claim(configVersion), null);
    const oldInsert = await dailyTransaction(db, false, (tx) =>
      tx.query(
        `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,status,email_state,question_revision)
       VALUES($1,'2027-02-04',$2,$3,'synthetic-conversation','synthetic-message','claimed','off',1)`,
        [watch.id, at, question.question]
      )
    );
    assert.equal(oldInsert.rowCount, 0);
    const a = await open();
    const b = await open();
    const claims = await Promise.all([
      a.claim(configVersion, { scheduledGrantRoute: route }),
      b.claim(configVersion, { scheduledGrantRoute: route })
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const first = claims.find(Boolean);
    assert.deepEqual(first.scheduledGrant, { grantId: approval.grantId, ordinal: 1 });
    assert.equal(first.emailPending, false);
    await a.settlement(first, 'submitted', 'synthetic-run');
    const dispatch = {
      watchId: first.watchId,
      date: first.date,
      runId: 'synthetic-run',
      scheduledAt: Date.parse(first.scheduledAt),
      ...first.scheduledGrant
    };
    assert.equal(
      await b.authorizeScheduledDispatch(dispatch, { ...route, model: 'other' }, configVersion),
      false
    );
    const decisions = await Promise.all([
      a.authorizeScheduledDispatch(dispatch, route, configVersion),
      b.authorizeScheduledDispatch(dispatch, route, configVersion)
    ]);
    assert.equal(decisions.filter(Boolean).length, 1);
    const cold = await open();
    assert.equal(await cold.authorizeScheduledDispatch(dispatch, route, configVersion), false);
    await cold.settlement(first, 'completed', 'synthetic-run');
    assert.deepEqual(await cold.pendingEmail(), []);
    assert.equal((await cold.list())[0].history[0].status, 'completed');

    now = at + dayMs;
    const second = await cold.claim(configVersion, { scheduledGrantRoute: route });
    assert.deepEqual(second.scheduledGrant, { grantId: approval.grantId, ordinal: 2 });
    const active = await cold.scheduledGrantStatus(watch.id);
    await cold.settlement(second, 'submitted', 'revocation-run');
    assert.equal(
      await web.updateScheduledGrant(watch.id, route, configVersion, active, null, 2),
      null
    );
    assert.equal(
      await cold.authorizeScheduledDispatch(
        {
          watchId: second.watchId,
          date: second.date,
          runId: 'revocation-run',
          scheduledAt: Date.parse(second.scheduledAt),
          ...second.scheduledGrant
        },
        route,
        configVersion
      ),
      false
    );
    await cold.settlement(second, 'completed', 'revocation-run');
    await web.save({ ...question, digestEnabled: true }, watch.id, {
      configVersion,
      digestVersion: digest
    });
    now += 30 * 60_000;
    const digestClaim = await cold.digest.claim(digest, configVersion, true);
    assert.deepEqual(digestClaim.rows, []);
    now = at + 2 * dayMs;
    assert.equal(await cold.claim(configVersion, { scheduledGrantRoute: route }), null);
  }
);
async function fixture(t, existing = true) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/pg-gui-daily-'));
  const settings = {
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
  };
  const old = new Map(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const servers = [];
  t.after(async () => {
    for (const svc of servers) await svc.close();
    for (const [key, previous] of old)
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    await rm(projectDir, { recursive: true, force: true });
  });
  const counters = { models: 0, mail: 0 };
  const opts = {
    projectDir,
    env,
    liveConfig,
    dailyClock: () => at,
    async fetchImpl() {
      counters.models++;
      throw Error('Unexpected model call');
    },
    async onDailyCompleted() {
      counters.mail++;
      throw Error('Unexpected mail');
    }
  };
  const web = async () => {
    const svc = await startLocalGui({ ...opts, processRole: 'web' });
    servers.push(svc);
    return svc;
  };
  const worker = async () => {
    const svc = await startLocalScheduledWorker({
      ...opts,
      env: { ...env, ETF_GUI_DAILY_AUTORUN: '1' }
    });
    servers.push(svc);
    return svc;
  };
  const sidecar = join(projectDir, 'gui-daily-watch');
  if (existing)
    await createResearchProject({
      directory: projectDir,
      config: prepareGuiLiveConfig(liveConfig, env).config
    });
  return { projectDir, web, worker, sidecar, counters };
}

test(
  'compiled prompt revision fences legacy edits atomically while preserving ordinary Watches',
  limits,
  async (t) => {
    const { projectDir, counters } = await fixture(t);
    const db = {
      workspace: (await inspectResearchProject({ projectDir })).projectId,
      connectionString
    };
    await initializeEmptyDaily(projectDir);
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => start);
    const store = await open();
    const ordinary = await store.save(question);
    const original = 'Synthetic original requirement';
    const compiled = await store.save({
      ...question,
      question: 'Synthetic execution prompt',
      originalQuestion: original
    });
    const row = async (id) =>
      dailyTransaction(
        db,
        true,
        async (tx) => (await tx.query('SELECT * FROM daily_watch WHERE id=$1', [id])).rows[0]
      );
    const legacyEdit = async (id, previous, text, localTime, enabled, binding = db) =>
      dailyTransaction(binding, false, (tx) =>
        tx.query(
          // The released v2.2.2 writer uses these columns, and changes
          // question_revision when the execution question changes.
          `UPDATE daily_watch SET question=$2,local_time=$3,enabled=$4,after_ms=$5,email_enabled=$6,
           email_version=$7,config_version=$8,digest_version=$9,email_confirmed_at_ms=$10,
           question_revision=$11 WHERE id=$1 RETURNING *`,
          [
            id,
            text,
            localTime,
            Number(enabled),
            start + 1,
            previous.email_enabled,
            previous.email_version,
            previous.config_version,
            previous.digest_version,
            previous.email_confirmed_at_ms,
            previous.question_revision + Number(previous.question !== text)
          ]
        )
      );
    const first = await row(compiled.id);
    const once = await store.save(
      {
        ...question,
        question: 'Synthetic once execution',
        originalQuestion: 'Synthetic once original',
        onceOn: '2027-02-05',
        requestId: 'w' + '1'.repeat(24)
      },
      undefined,
      { configVersion: 'fixture-config' }
    );
    const onceRow = await row(once.id);
    assert.equal(onceRow.original_question, 'Synthetic once original');
    assert.equal(onceRow.original_question_revision, 1);
    assert.equal(onceRow.question_revision, 1);
    // Previously settled, synthetic occurrence: a rejected old writer must
    // also leave the separate authoritative history untouched.
    await dailyTransaction(db, false, (tx) =>
      tx.query(
        `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,run_id,status,email_state,question_revision)
         VALUES($1,'2027-02-03',$2,$3,'synthetic-prior','synthetic-message','synthetic-run','completed','off',1)`,
        [compiled.id, at - 86400000, first.question]
      )
    );
    const history = () =>
      dailyTransaction(
        db,
        true,
        async (tx) =>
          (await tx.query('SELECT * FROM daily_occurrence WHERE watch_id=$1', [compiled.id])).rows
      );
    const priorHistory = await history();
    assert.equal(priorHistory.length, 1);
    assert.equal(first.original_question, original);
    assert.equal(first.question_revision, 1);
    assert.equal(first.original_question_revision, 1);
    // Reject the whole legacy UPDATE, not just one of its values.
    await assert.rejects(
      legacyEdit(compiled.id, first, 'Stale legacy execution override', '09:45', false),
      /POSTGRES_SQL_23514/
    );
    assert.deepEqual(await row(compiled.id), first);
    await assert.rejects(
      store.save({ ...question, question: 'Missing original confirmation' }, compiled.id),
      /GUI_DAILY_COMPILED_PROMPT_RECONFIRM/
    );
    assert.deepEqual(await row(compiled.id), first);

    const ordinaryFirst = await row(ordinary.id);
    assert.equal(
      (await legacyEdit(ordinary.id, ordinaryFirst, 'Old ordinary edit', '10:45', false)).rowCount,
      1
    );
    const ordinaryAfter = await row(ordinary.id);
    assert.equal(ordinaryAfter.question_revision, 2);
    assert.equal(ordinaryAfter.original_question, null);
    assert.equal(ordinaryAfter.original_question_revision, null);
    assert.equal(ordinaryAfter.enabled, 0);
    const other = { ...db, workspace: randomUUID() };
    const otherStore = await openPostgresDailyWatch(projectDir, other, true);
    assert.deepEqual(await otherStore.list(), []);
    assert.equal(
      (await legacyEdit(compiled.id, first, first.question, '09:45', false, other)).rowCount,
      0
    );
    assert.deepEqual(await row(compiled.id), first);

    await store.save(
      { ...question, question: 'Recompiled with same original', originalQuestion: original },
      compiled.id
    );
    let verified = await row(compiled.id);
    assert.equal(verified.original_question, original);
    assert.equal(verified.question_revision, 2);
    assert.equal(verified.original_question_revision, 2);
    const newOriginal = 'Revised original requirement';
    await store.save(
      { ...question, question: verified.question, originalQuestion: newOriginal },
      compiled.id
    );
    verified = await row(compiled.id);
    assert.equal(verified.original_question, newOriginal);
    assert.equal(verified.question_revision, 3);
    assert.equal(verified.original_question_revision, 3);
    await store.save(
      { ...question, question: newOriginal, originalQuestion: newOriginal },
      compiled.id
    );
    verified = await row(compiled.id);
    assert.equal(verified.question, newOriginal);
    assert.equal(verified.original_question_revision, 4);
    const afterPause = (await legacyEdit(compiled.id, verified, verified.question, '09:45', false))
      .rows[0];
    assert.equal(afterPause.enabled, 0);
    assert.equal(afterPause.original_question_revision, 4);
    assert.equal(afterPause.original_question, newOriginal);
    const cold = (await (await open()).list()).find((v) => v.id === compiled.id);
    assert.equal(cold.originalQuestion, newOriginal);
    assert.equal(cold.question, newOriginal);
    assert.equal(cold.enabled, false);
    assert.equal(cold.localTime, '09:45');
    assert.deepEqual(await history(), priorHistory);
    assert.deepEqual(counters, { models: 0, mail: 0 });
  }
);

test(
  'PG web opens no SQLite ledger with autorun off; persisted tasks survive a Web restart',
  limits,
  async (t) => {
    const { web, sidecar } = await fixture(t, false);
    const first = await web();
    const response = await fetch(first.origin + '/api/daily-watch', {
      method: 'POST',
      headers: { origin: first.origin, 'content-type': 'application/json' },
      body: JSON.stringify(question)
    });
    assert.equal(response.status, 201);
    const saved = await response.json();
    await first.close();
    const cold = await web();
    const page = await read(cold);
    assert.equal(page.autorun, false);
    assert.deepEqual(
      page.items.map((x) => x.id),
      [saved.id]
    );
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG Daily Watch and Digest open, claim and cold-read without the SQLite module',
  limits,
  async (t) => {
    const { projectDir, web, counters, sidecar } = await fixture(t);
    const { projectId } = await inspectResearchProject({ projectDir });
    const cli = async (mode) =>
      JSON.parse(
        (
          await exec(
            process.execPath,
            [
              '--no-experimental-sqlite',
              'test/fixtures/daily-postgres-no-sqlite.mjs',
              mode,
              projectDir,
              projectId
            ],
            { timeout: 15_000 }
          )
        ).stdout
      );
    const { pid, ...before } = await cli('seed');
    const { pid: coldPid, ...cold } = await cli('cold');
    assert.notEqual(coldPid, pid);
    assert.deepEqual(cold, before);
    const page = await read(await web());
    assert.deepEqual(
      page.items.map((item) => item.history),
      cold.history.map((item) => item.history)
    );
    assert.deepEqual(page.digest.history, cold.digest.history);
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test('daily initialization has only its current mode and refuses historic archives without opening them', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/retired-daily-command-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const archive = join(projectDir, 'gui-daily-watch');
  await mkdir(archive);
  const file = join(archive, 'watch.sqlite');
  const wal = file + '-wal';
  const bytes = Buffer.from('synthetic untouched archive');
  await writeFile(file, bytes);
  await writeFile(wal, bytes);
  for (const mode of ['import', 'verify', 'unknown']) {
    await assert.rejects(
      exec(
        process.execPath,
        ['--no-experimental-sqlite', 'src/gui-host/migrate-daily.mts', mode, projectDir],
        { env: { PATH: process.env.PATH }, timeout: 10000 }
      ),
      (error) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, '');
        assert.equal(error.stderr.trim(), 'GUI_DAILY_INITIALIZE_USAGE');
        return true;
      }
    );
  }
  await assert.rejects(
    exec(
      process.execPath,
      [
        '--no-experimental-sqlite',
        'src/gui-host/migrate-daily.mts',
        'initialize-empty',
        projectDir
      ],
      { env: { PATH: process.env.PATH }, timeout: 10000 }
    ),
    (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.equal(error.stderr.trim(), 'GUI_DAILY_MIGRATION_REQUIRED');
      return true;
    }
  );
  assert.deepEqual(await readFile(file), bytes);
  assert.deepEqual(await readFile(wal), bytes);
});

test(
  'PG reads pre-existing Watch and digest identities and holds ambiguous mail across restart',
  limits,
  async (t) => {
    const { projectDir, web, worker, sidecar, counters } = await fixture(t);
    const project = await inspectResearchProject({ projectDir });
    const configVersion = dailyWatchConfigVersion(project);
    const db = { connectionString, workspace: project.projectId };
    const now = at;
    const { watchIds, day, emailVersion, digestVersion, expected } =
      await seedExistingPostgresDailyHistory(db, {
        question: question.question,
        configVersion,
        start,
        due: at
      });
    await assert.rejects(initializeEmptyDaily(projectDir), {
      code: 'GUI_DAILY_INITIALIZE_BINDING_EXISTS'
    });
    const ledger = await openPostgresDailyWatch(projectDir, db, false, () => now);
    assert.deepEqual(await ledger.list({ emailVersion, configVersion, digestVersion }), expected);
    assert.equal(await ledger.claim(configVersion), null);
    assert.equal(await ledger.digest.claim(digestVersion, configVersion, true), null);
    assert.equal(await ledger.digest.confirmed(day, digestVersion), false);
    assert.equal(await ledger.emailConfirmed(watchIds[0], day, emailVersion), false);
    const first = await worker();
    await first.sweepDaily();
    await first.close();
    const cold = await worker();
    await cold.sweepDaily();
    await cold.close();
    const page = await read(await web());
    assert.deepEqual(
      page.items.map((x) => x.id),
      watchIds
    );
    assert.equal(page.items[0].history[0].emailStatus, 'unknown');
    assert.equal(page.items[1].history[0].status, 'unknown');
    assert.equal(page.digest.history[0].status, 'unknown');
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG startup and explicit initialization refuse any legacy path without touching it',
  limits,
  async (t) => {
    const { projectDir, web, worker, sidecar, counters } = await fixture(t);
    const { projectId: workspace } = await inspectResearchProject({ projectDir });
    const db = { connectionString, workspace };
    await assert.rejects(web(), { code: 'GUI_DAILY_BINDING_REQUIRED' });
    await mkdir(sidecar);
    const file = join(sidecar, 'watch.sqlite');
    const bytes = Buffer.from('synthetic pre-existing legacy file, not a database to read');
    await writeFile(file, bytes);
    for (const operation of [web, worker, () => initializeEmptyDaily(projectDir)])
      await assert.rejects(operation(), { code: 'GUI_DAILY_MIGRATION_REQUIRED' });
    assert.equal(await dailyTransaction(db, true, async (_tx, origin) => origin), undefined);
    assert.deepEqual(await readFile(file), bytes);
    assert.deepEqual(counters, { models: 0, mail: 0 });
  }
);

test(
  'PG initializes only a completely empty workspace, under the existing Worker lease',
  limits,
  async (t) => {
    const { projectDir, web, sidecar, counters } = await fixture(t);
    const { projectId: workspace } = await inspectResearchProject({ projectDir });
    const db = { connectionString, workspace };
    const lease = await acquirePostgresScheduledWorker(db);
    try {
      await assert.rejects(initializeEmptyDaily(projectDir), {
        code: 'SCHEDULED_WORKER_ALREADY_RUNNING'
      });
    } finally {
      await lease.close();
    }
    const cli = async () =>
      JSON.parse(
        (
          await exec(
            process.execPath,
            [
              '--no-experimental-sqlite',
              'src/gui-host/migrate-daily.mts',
              'initialize-empty',
              projectDir
            ],
            { timeout: 15000 }
          )
        ).stdout
      );
    const empty = {
      verified: true,
      counts: { watch: 0, occurrence: 0, digest_config: 0, digest_day: 0 }
    };
    assert.deepEqual(await cli(), empty);
    assert.deepEqual(await cli(), empty);
    const gui = await web();
    const result = await fetch(gui.origin + '/api/daily-watch', {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(question)
    });
    assert.equal(result.status, 201);
    const before = await read(gui);
    await assert.rejects(initializeEmptyDaily(projectDir), {
      code: 'GUI_DAILY_INITIALIZE_NOT_EMPTY'
    });
    assert.deepEqual(await read(gui), before);
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG concurrent Web/Worker writers and lost claim acknowledgement do not duplicate or expose cross-project rows',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t);
    const db = {
      workspace: (await inspectResearchProject({ projectDir })).projectId,
      connectionString
    };
    await initializeEmptyDaily(projectDir);
    let now = start;
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
    const a = await open(),
      b = await open();
    const requestId = 'w123456789012345678901234';
    const input = { ...question, requestId, emailEnabled: true };
    const options = { emailVersion: 'confirmed', fullWatchEmail: true };
    const [one, two] = await Promise.all([
      a.save(input, undefined, options),
      b.save(input, undefined, options)
    ]);
    assert.deepEqual(one, two);
    await assert.rejects(
      b.save({ ...input, question: 'mismatch' }, undefined, options),
      /GUI_DAILY_ID_CONFLICT/
    );
    const blocker = new pg.Client({ connectionString });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(dailyScope(db.workspace))]);
      const edit = b.save({ ...question, question: 'Edited' }, one.id);
      assert.equal((await a.list())[0].question, question.question);
      await blocker.query('ROLLBACK');
      await edit;
    } finally {
      await blocker.end();
    }
    const digest = 'destination';
    const item = await b.save(
      { ...question, question: 'Later', localTime: '09:15', digestEnabled: true },
      undefined,
      { digestVersion: digest }
    );
    await a.digest.save({ localTime: '09:00', enabled: true }, digest);
    now = at;
    const [slot, other] = await Promise.all([
      a.digest.claim(digest, null, true),
      b.digest.claim(digest, null, true)
    ]);
    assert.equal([slot, other].filter(Boolean).length, 1);
    const { date } = slot ?? other;
    assert.equal(await a.digest.confirmed(date, digest), true);
    await b.save({ ...question, localTime: '09:15', digestEnabled: false }, item.id);
    assert.equal(await a.digest.confirmed(date, digest), false);
    const original = pg.Client.prototype.query;
    let injected = 0;
    try {
      pg.Client.prototype.query = async function (sql, ...args) {
        const result = await original.call(this, sql, ...args);
        if (sql === 'COMMIT' && injected++ === 0) throw Error('Synthetic lost ACK');
        return result;
      };
      await assert.rejects(a.claim(), /POSTGRES_ACK_UNKNOWN/);
    } finally {
      pg.Client.prototype.query = original;
    }
    assert.equal(injected, 1);
    const cold = await open();
    assert.equal((await cold.pending()).length, 1);
    assert.equal(await cold.claim(), null);
    const [claim] = await cold.pending();
    await a.freezeBaseline(claim, null);
    await assert.rejects(
      b.freezeBaseline(claim, { unexpected: true }),
      /GUI_DAILY_BASELINE_CHANGED/
    );
    await b.settlement(claim, 'completed', 'run-1');
    assert.equal(
      await a.emailConfirmed(one.id, claim.date, 'confirmed', { fullWatchEmail: true }),
      true
    );
    await a.save({ ...question, emailEnabled: false }, one.id);
    assert.equal(
      await b.emailConfirmed(one.id, claim.date, 'confirmed', { fullWatchEmail: true }),
      false
    );
    const isolated = await openPostgresDailyWatch(
      projectDir,
      { ...db, workspace: randomUUID() },
      true
    );
    assert.deepEqual(await isolated.list(), []);
    now += 86400000;
    const pair = await Promise.all([a.claim(), b.claim()]);
    assert.equal(pair.filter(Boolean).length, 1);
  }
);

test(
  'PG digest delivery rechecks consent asynchronously and never authorizes a legacy sync callback',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t, false);
    let now = start,
      attempts = 0,
      sends = 0;
    let web;
    const ownerDailyDigest = {
      version: 'digest-fixture',
      recipientPreview: 'owner@example.invalid',
      async deliver(job) {
        attempts++;
        assert.equal(job.confirmed(), false);
        assert.equal(await job.confirmCurrent(), true);
        const response = await post('/api/daily-digest', { enabled: false, localTime: '09:00' });
        assert.equal(response.status, 200);
        if (await job.confirmCurrent()) sends++;
        return { status: 'not-dispatched' };
      }
    };
    const options = {
      projectDir,
      env,
      liveConfig,
      ownerDailyDigest,
      dailyClock: () => now,
      fetchImpl() {
        assert.fail('No model call allowed');
      }
    };
    web = await startLocalGui({ ...options, processRole: 'web' });
    const post = (path, body) =>
      fetch(web.origin + path, {
        method: 'POST',
        headers: { origin: web.origin, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
    let worker;
    try {
      const consentToken = (await read(web)).digest.consentToken;
      assert.equal(
        (
          await post('/api/daily-watch', {
            ...question,
            digestEnabled: true,
            digestConsentToken: consentToken
          })
        ).status,
        201
      );
      assert.equal(
        (await post('/api/daily-digest', { enabled: true, localTime: '09:00', consentToken }))
          .status,
        200
      );
      worker = await startLocalScheduledWorker(options);
      now = at;
      await worker.sweepDigest();
      await worker.sweepDigest();
      assert.deepEqual([attempts, sends], [1, 0]);
      const page = await read(web);
      assert.equal(page.digest.enabled, false);
      assert.equal(page.digest.history[0].status, 'not-dispatched');
    } finally {
      await worker?.close();
      await web.close();
    }
  }
);

// No model or provider is used. This exercises the actual scoped PostgreSQL
// ledger, a cold reopen and the Worker which owns existing pending delivery.
test(
  'PG unsent Watch mail and frozen digest remain bound to the executed question revision',
  limits,
  async (t) => {
    const { projectDir, worker, counters } = await fixture(t);
    const project = await inspectResearchProject({ projectDir });
    const db = { workspace: project.projectId, connectionString };
    await initializeEmptyDaily(projectDir);
    let now = start;
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
    const ledger = await open();
    const configVersion = dailyWatchConfigVersion(project);
    const emailVersion = 'injected-owner-mail@1';
    const digestVersion = 'synthetic-digest';
    const mail = { configVersion, emailVersion, fullWatchEmail: true };
    const digest = { configVersion, digestVersion };
    const one = await ledger.save(
      { ...question, question: 'Synthetic A', emailEnabled: true },
      undefined,
      mail
    );
    const two = await ledger.save(
      { ...question, question: 'Synthetic C', emailEnabled: true },
      undefined,
      mail
    );
    const firstDigest = await ledger.save(
      { ...question, question: 'Synthetic D', digestEnabled: true },
      undefined,
      digest
    );
    const secondDigest = await ledger.save(
      { ...question, question: 'Synthetic E', digestEnabled: true },
      undefined,
      digest
    );
    await ledger.digest.save({ enabled: true, localTime: '09:30' }, digestVersion);
    now = at;
    const claims = new Map();
    for (let n = 0; n < 4; n++) {
      const claim = await ledger.claim(configVersion, { emailVersion, fullWatchEmail: true });
      assert.ok(claim);
      claims.set(claim.watchId, claim);
      await ledger.settlement(claim, 'submitted', 'synthetic-run-' + n);
      if (claim.watchId !== two.id)
        await ledger.settlement(claim, 'completed', 'synthetic-run-' + n);
    }
    assert.equal(await ledger.claim(configVersion), null);
    const first = claims.get(one.id),
      second = claims.get(two.id);
    const oldDigest = claims.get(firstDigest.id),
      unchangedDigest = claims.get(secondDigest.id);
    assert.equal(await ledger.emailConfirmed(one.id, first.date, emailVersion), true);
    assert.equal(
      await ledger.emailConfirmed(one.id, first.date, emailVersion, { fullWatchEmail: true }),
      true
    );
    now += 1;
    await ledger.save({ ...question, question: 'Synthetic B' }, one.id, mail);
    await ledger.save({ ...question, question: 'Synthetic A' }, one.id, mail);
    await ledger.save({ ...question, question: 'Synthetic F' }, two.id, mail);
    // Another process may settle the original run after the edit.
    await ledger.settlement(second, 'completed', 'synthetic-run-1');
    await ledger.save({ ...question, question: 'Synthetic D changed' }, firstDigest.id, digest);
    const cold = await open();
    for (const claim of [first, second]) {
      assert.equal(await cold.emailConfirmed(claim.watchId, claim.date, emailVersion), false);
      assert.equal(
        await cold.emailConfirmed(claim.watchId, claim.date, emailVersion, {
          fullWatchEmail: true
        }),
        false
      );
    }
    const originalOccurrence = (id) =>
      dailyTransaction(
        db,
        true,
        async (tx) =>
          (
            await tx.query(
              'SELECT question,question_revision,conversation_id,message_id,run_id,status,email_state FROM daily_occurrence WHERE watch_id=$1',
              [id]
            )
          ).rows[0]
      );
    const earlier = await originalOccurrence(one.id);
    assert.deepEqual(earlier, {
      question: 'Synthetic A',
      question_revision: 1,
      conversation_id: first.conversationId,
      message_id: first.messageId,
      run_id: 'synthetic-run-0',
      status: 'completed',
      email_state: 'pending'
    });
    // Existing Worker must settle not-dispatched without invoking its real
    // delivery hook, or restarting any already claimed research.
    const svc = await worker();
    await svc.sweepDaily();
    await svc.sweepDaily();
    assert.deepEqual(counters, { models: 0, mail: 0 });
    assert.deepEqual(await originalOccurrence(one.id), {
      ...earlier,
      email_state: 'not-dispatched'
    });
    assert.equal((await originalOccurrence(two.id)).email_state, 'not-dispatched');
    assert.equal(await cold.eligibleBriefCopy(one.id, first.date, emailVersion), null);
    now = at + 30 * 60_000;
    const slot = await cold.digest.claim(digestVersion, configVersion, true);
    assert.ok(slot);
    assert.deepEqual(
      slot.rows.find((row) => row.watchId === firstDigest.id),
      { watchId: firstDigest.id, localTime: '09:00', status: 'not-run' }
    );
    assert.deepEqual(
      slot.rows.find((row) => row.watchId === secondDigest.id),
      {
        watchId: secondDigest.id,
        localTime: '09:00',
        status: 'completed',
        conversationId: unchangedDigest.conversationId,
        messageId: unchangedDigest.messageId,
        runId: 'synthetic-run-3'
      }
    );
    assert.equal(
      (await originalOccurrence(firstDigest.id)).conversation_id,
      oldDigest.conversationId
    );
    assert.equal(await cold.digest.confirmed(slot.date, digestVersion), true);
    await ledger.save({ ...question, question: 'Synthetic E changed' }, secondDigest.id, digest);
    await ledger.save({ ...question, question: 'Synthetic E' }, secondDigest.id, digest);
    assert.equal(await cold.digest.confirmed(slot.date, digestVersion), false);
    assert.equal(await cold.digest.claim(digestVersion, configVersion, true), null);
    // A later day's genuinely current question remains eligible only once.
    now = at + 86400000;
    const next = await cold.claim(configVersion, { emailVersion, fullWatchEmail: true });
    assert.equal(next.watchId, one.id);
    assert.equal(next.revision, 3);
    await cold.settlement(next, 'completed', 'synthetic-next-day');
    assert.equal(await cold.emailConfirmed(next.watchId, next.date, emailVersion), true);
    assert.equal(
      await cold.emailConfirmed(next.watchId, next.date, emailVersion, { fullWatchEmail: true }),
      true
    );
    await cold.emailSettlement(next, 'accepted');
    assert.equal(await cold.emailConfirmed(next.watchId, next.date, emailVersion), false);
    assert.deepEqual(counters, { models: 0, mail: 0 });
  }
);

// Same instrument, different threshold; no model or transport invocation.
test(
  'PG editing the same Watch threshold invalidates only the old question revision',
  limits,
  async (t) => {
    const { projectDir, worker, counters } = await fixture(t);
    const project = await inspectResearchProject({ projectDir });
    const db = { workspace: project.projectId, connectionString };
    await initializeEmptyDaily(projectDir);
    let now = start;
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
    const ledger = await open();
    const configVersion = dailyWatchConfigVersion(project);
    const emailVersion = 'injected-owner-mail@1';
    const mail = { configVersion, emailVersion, fullWatchEmail: true };
    const original = 'Synthetic instrument A: report a change of 3%';
    const revised = 'Synthetic instrument A: report a change of 5%';

    const definition = async (id) =>
      dailyTransaction(
        db,
        true,
        async (tx) =>
          (
            await tx.query(
              `SELECT id,question,question_revision,local_time,
                      email_enabled,email_version,email_confirmed_at_ms
               FROM daily_watch WHERE id=$1`,
              [id]
            )
          ).rows[0]
      );
    const history = async (id) =>
      dailyTransaction(
        db,
        true,
        async (tx) =>
          (
            await tx.query(
              `SELECT day,instant,question,question_revision,
                      conversation_id,message_id,run_id,status,
                      email_version,email_state
               FROM daily_occurrence WHERE watch_id=$1 ORDER BY day`,
              [id]
            )
          ).rows
      );

    const watch = await ledger.save(
      {
        ...question,
        question: original,
        localTime: '09:15',
        emailEnabled: true
      },
      undefined,
      mail
    );
    const initial = await definition(watch.id);
    assert.equal(initial.question_revision, 1);
    // Time-only control before any occurrence has been claimed.
    now += 1;
    await ledger.save({ ...question, question: original, emailEnabled: true }, watch.id, mail);
    const before = await definition(watch.id);
    assert.equal(before.local_time, '09:00');
    assert.deepEqual(before, { ...initial, local_time: '09:00' });

    now = at;
    const old = await ledger.claim(configVersion, {
      emailVersion,
      fullWatchEmail: true
    });
    assert.ok(old);
    assert.equal(old.watchId, watch.id);
    assert.equal(old.question, original);
    assert.equal(old.revision, 1);
    assert.equal(old.emailPending, true);
    await ledger.settlement(old, 'submitted', 'synthetic-threshold-run');
    await ledger.settlement(old, 'completed', 'synthetic-threshold-run');
    for (const fullWatchEmail of [false, true]) {
      assert.equal(
        await ledger.emailConfirmed(watch.id, old.date, emailVersion, {
          fullWatchEmail
        }),
        true
      );
    }
    const oldHistory = await history(watch.id);
    assert.equal(oldHistory.length, 1);
    assert.equal(oldHistory[0].question, original);
    assert.equal(oldHistory[0].question_revision, 1);
    assert.equal(oldHistory[0].conversation_id, old.conversationId);
    assert.equal(oldHistory[0].message_id, old.messageId);
    assert.equal(oldHistory[0].run_id, 'synthetic-threshold-run');
    assert.equal(oldHistory[0].status, 'completed');
    assert.equal(oldHistory[0].email_state, 'pending');
    assert.equal((await ledger.pendingEmail()).length, 1);

    // Same instrument and recipient; only the execution question changes.
    now += 1;
    const edited = await ledger.save(
      { ...question, question: revised, emailEnabled: true },
      watch.id,
      mail
    );
    assert.equal(edited.id, watch.id);
    assert.deepEqual(await definition(watch.id), {
      ...before,
      question: revised,
      question_revision: 2
    });
    const cold = await open();
    assert.deepEqual(await history(watch.id), oldHistory);
    for (const fullWatchEmail of [false, true]) {
      assert.equal(
        await cold.emailConfirmed(watch.id, old.date, emailVersion, {
          fullWatchEmail
        }),
        false
      );
    }
    assert.equal(await cold.claim(configVersion), null);
    const svc = await worker();
    for (let sweep = 0; sweep < 2; sweep++) {
      await svc.sweepDaily();
      assert.deepEqual(counters, { models: 0, mail: 0 });
      assert.deepEqual(await history(watch.id), [
        { ...oldHistory[0], email_state: 'not-dispatched' }
      ]);
      assert.deepEqual(await cold.pendingEmail(), []);
      assert.equal(await cold.eligibleBriefCopy(watch.id, old.date, emailVersion), null);
    }
    now = at + 86400000;
    const next = await cold.claim(configVersion, {
      emailVersion,
      fullWatchEmail: true
    });
    assert.ok(next);
    assert.equal(next.watchId, watch.id);
    assert.notEqual(next.date, old.date);
    assert.equal(next.question, revised);
    assert.equal(next.revision, 2);
    assert.equal(next.emailPending, true);
    assert.equal(await cold.claim(configVersion, { emailVersion, fullWatchEmail: true }), null);
    const finalHistory = await history(watch.id);
    assert.equal(finalHistory.length, 2);
    assert.deepEqual(finalHistory[0], {
      ...oldHistory[0],
      email_state: 'not-dispatched'
    });
    assert.equal(finalHistory[1].question, revised);
    assert.equal(finalHistory[1].question_revision, 2);
    assert.equal(finalHistory[1].status, 'claimed');
    assert.deepEqual(counters, { models: 0, mail: 0 });
  }
);
