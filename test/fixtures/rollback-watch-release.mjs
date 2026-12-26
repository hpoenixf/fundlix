// One offline qualification against an actual, already verified released archive.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  dailyWatchConfigVersion,
  inspectResearchProject
} from '../../dist/src/research-project/project.mts';
import { initializeEmptyDaily } from '../../dist/src/gui-host/migrate-daily.mts';
import {
  dailyTransaction,
  openPostgresDailyWatch
} from '../../dist/src/gui-host/daily-postgres.mts';
import { startLocalGui } from '../../dist/src/gui-host/server.mts';

const previousRoot = process.env.SYNTHETIC_PREVIOUS_RELEASE;
const scratch = process.env.SYNTHETIC_ROLLBACK_SCRATCH;
const connectionString = process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL;
assert.ok(previousRoot && scratch && connectionString);
const address = new URL(connectionString);
assert.equal(address.protocol, 'postgresql:');
assert.equal(address.hostname, '127.0.0.1');
assert.match(address.pathname, /^\/rollback_[a-f0-9]{12}$/);
assert.equal(process.env.OPEN_ETF_AGENT_RUNTIME_STORE, 'postgres');

const receipt = (await readFile(join(previousRoot, 'release.receipt'), 'utf8')).trimEnd();
for (const identity of [
  'version=2.2.2',
  'commit=76172dbcd5803de9b95cd77a67441887bfdac7f4',
  'tree=c2070a3f79c8805c231c46b9e3332190c7ac2d32'
]) {
  assert.equal(receipt.split('\n').filter((line) => line === identity).length, 1);
}
const previous = (path) =>
  import(pathToFileURL(resolve(previousRoot, 'dist/src', path)).href);
const previousProject = await previous('research-project/project.mts');
const previousConfig = await previous('gui-host/live-config.mts');
const previousHost = await previous('gui-host/server.mts');
const projectDir = await mkdtemp(join(scratch, 'project-'));

const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder', ETF_GUI_DAILY_AUTORUN: '0' };
const liveConfig = {
  gateway: {
    // The released loopback Watch entry requires its existing historical
    // freeform profile. The fixture never contacts that provider.
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
let now = Date.parse('2027-02-04T08:00:00+08:00');
let oldWeb, oldWorker, newWeb;
const calls = { model: 0, mail: 0, externalFetch: 0 };
const actualFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    calls.externalFetch++;
    throw Error('Unexpected external request');
  }
  return actualFetch(input, init);
};
const options = {
  projectDir,
  env,
  liveConfig,
  dailyClock: () => now,
  async fetchImpl() {
    calls.model++;
    throw Error('Unexpected model dispatch');
  },
  async onDailyCompleted() {
    calls.mail++;
    throw Error('Unexpected mail dispatch');
  }
};
const post = async (server, id, body) => {
  const response = await fetch(server.origin + '/api/daily-watch/' + id, {
    method: 'POST',
    headers: { origin: server.origin, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
};
const page = async (server) => {
  const response = await fetch(server.origin + '/api/daily-watch');
  assert.equal(response.status, 200);
  return response.json();
};

try {
  // The original released application makes the project; the next application
  // then writes expanded-schema rows against that exact surviving Project.
  await previousProject.createResearchProject({
    directory: projectDir,
    config: previousConfig.prepareGuiLiveConfig(liveConfig, env).config
  });
  const oldProject = await previousProject.inspectResearchProject({ projectDir });
  const nextProject = await inspectResearchProject({ projectDir });
  assert.equal(nextProject.projectId, oldProject.projectId);
  const configVersion = previousProject.dailyWatchConfigVersion(oldProject);
  assert.equal(dailyWatchConfigVersion(nextProject), configVersion);
  const db = { workspace: nextProject.projectId, connectionString };
  await initializeEmptyDaily(projectDir);
  const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
  const ledger = await open();
  const save = (value) => ledger.save(value, undefined, { configVersion });
  const ordinary = await save({
    question: 'Synthetic ordinary watch',
    localTime: '11:00',
    enabled: true
  });
  const compiled = await save({
    question: 'Synthetic compiled execution prompt',
    originalQuestion: 'Synthetic reviewed original',
    localTime: '12:00',
    enabled: true
  });
  const retired = await save({
    question: 'Synthetic archive watch',
    localTime: '09:00',
    enabled: true
  });
  const row = async (id) =>
    dailyTransaction(db, true, async (tx) =>
      (await tx.query('SELECT * FROM daily_watch WHERE id=$1', [id])).rows[0]
    );
  const history = () =>
    dailyTransaction(db, true, async (tx) =>
      (await tx.query('SELECT * FROM daily_occurrence ORDER BY watch_id,day')).rows
    );
  // A pre-existing completed synthetic occurrence for each affected watch.
  // No generated research response or outbound delivery is needed for this proof.
  for (const item of [compiled, retired]) {
    await dailyTransaction(db, false, (tx) =>
      tx.query(
        `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,run_id,status,email_state,question_revision)
         VALUES($1,'2027-02-03',$2,$3,$4,$5,$6,'completed','off',1)`,
        [
          item.id,
          now - 86_400_000,
          item.question,
          'synthetic-conversation-' + item.id,
          'synthetic-message-' + item.id,
          'synthetic-run-' + item.id
        ]
      )
    );
  }
  const archived = await ledger.archive(retired.id);
  assert.equal(archived.archived, true);
  assert.equal(archived.enabled, false);
  const originalHistory = await history();
  assert.equal(originalHistory.length, 2);
  const originalArchivedRow = await row(retired.id);
  const originalCompiledRow = await row(compiled.id);
  assert.equal(originalCompiledRow.original_question_revision, 1);
  ledger.close();

  oldWeb = await previousHost.startLocalGui({ ...options, processRole: 'web' });
  assert.equal((await page(oldWeb)).items.length, 3);
  const ordinaryEdit = await post(oldWeb, ordinary.id, {
    question: 'Synthetic ordinary edited',
    localTime: '11:15',
    enabled: true
  });
  assert.equal(ordinaryEdit.status, 200);
  assert.equal(ordinaryEdit.body.id, ordinary.id);
  assert.equal((await row(ordinary.id)).question_revision, 2);

  const originalExecution = {
    question: originalCompiledRow.question,
    localTime: originalCompiledRow.local_time
  };
  const pause = await post(oldWeb, compiled.id, { ...originalExecution, enabled: false });
  assert.equal(pause.status, 200);
  assert.equal(pause.body.enabled, false);
  const resume = await post(oldWeb, compiled.id, { ...originalExecution, enabled: true });
  assert.equal(resume.status, 200);
  assert.equal(resume.body.enabled, true);
  const compiledBeforeRejectedEdit = await row(compiled.id);
  assert.equal(compiledBeforeRejectedEdit.original_question, 'Synthetic reviewed original');
  assert.equal(compiledBeforeRejectedEdit.original_question_revision, 1);
  assert.equal(compiledBeforeRejectedEdit.question_revision, 1);

  const stale = await post(oldWeb, compiled.id, {
    ...originalExecution,
    question: 'Synthetic stale replacement',
    localTime: '12:15',
    enabled: false
  });
  assert.equal(stale.status, 500);
  assert.equal(stale.body.error, 'POSTGRES_SQL_23514');
  assert.deepEqual(await row(compiled.id), compiledBeforeRejectedEdit);

  const revive = await post(oldWeb, retired.id, {
    question: originalArchivedRow.question,
    localTime: originalArchivedRow.local_time,
    enabled: true
  });
  assert.equal(revive.status, 500);
  assert.equal(revive.body.error, 'POSTGRES_SQL_23514');
  assert.deepEqual(await row(retired.id), originalArchivedRow);
  assert.deepEqual(await history(), originalHistory);
  await oldWeb.close();
  oldWeb = undefined;

  // Only the archived watch's slot is now due. The original released Worker
  // may acquire its ordinary isolated lease, but must neither claim it nor
  // dispatch. All other enabled watches have future times.
  now = Date.parse('2027-02-04T09:05:00+08:00');
  const observer = await open();
  assert.equal(await observer.workerActive(), false);
  oldWorker = await previousHost.startLocalScheduledWorker({
    ...options,
    env: { ...env, ETF_GUI_DAILY_AUTORUN: '1' }
  });
  assert.equal(await observer.workerActive(), true);
  await oldWorker.sweepDaily();
  assert.deepEqual(await history(), originalHistory);
  await oldWorker.close();
  oldWorker = undefined;
  assert.equal(await observer.workerActive(), false);
  observer.close();

  // Cold reopen through the next actual Web entry; no new rendering of history.
  newWeb = await startLocalGui({ ...options, processRole: 'web' });
  const cold = (await page(newWeb)).items;
  assert.equal(cold.length, 3);
  const coldCompiled = cold.find((item) => item.id === compiled.id);
  const coldArchived = cold.find((item) => item.id === retired.id);
  assert.equal(coldCompiled.originalQuestion, 'Synthetic reviewed original');
  assert.equal(coldCompiled.question, originalExecution.question);
  assert.equal(coldCompiled.enabled, true);
  assert.equal(coldArchived.archived, true);
  assert.equal(coldArchived.enabled, false);
  assert.equal(cold.find((item) => item.id === ordinary.id).question, 'Synthetic ordinary edited');
  for (const item of [coldCompiled, coldArchived]) {
    const original = originalHistory.find((entry) => entry.watch_id === item.id);
    assert.equal(item.history.length, 1);
    assert.equal(item.history[0].runId, original.run_id);
    assert.equal(item.history[0].conversationId, original.conversation_id);
    assert.equal(item.history[0].messageId, original.message_id);
  }
  assert.deepEqual(await history(), originalHistory);
  assert.deepEqual(calls, { model: 0, mail: 0, externalFetch: 0 });
} finally {
  await newWeb?.close();
  await oldWorker?.close();
  await oldWeb?.close();
  globalThis.fetch = actualFetch;
  await rm(projectDir, { recursive: true, force: true });
}
console.log(
  'SYNTHETIC_ROLLBACK_PROOF ' +
    JSON.stringify({
      previousVersion: '2.2.2',
      priorWatchEdits: 3,
      rejectedStaleWrites: 2,
      exactHistoricalOccurrences: 2,
      previousWorkerLeaseObserved: true,
      nextColdRead: true,
      calls
    })
);
