import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
const {
  GITHUB_SHA: sha,
  BEFORE: before,
  GITHUB_TOKEN: token,
  GITHUB_REPOSITORY: repo,
  GITHUB_REPOSITORY_ID: eventRepositoryId,
  GITHUB_REPOSITORY_OWNER: eventOwner,
  GITHUB_REF: eventRef
} = process.env;
const match =
  /^refs\/heads\/(main|release\/(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8}))$/.exec(
    eventRef ?? ''
  );
if (!match) throw new Error('Unsupported release branch');
const branch = match[1];
const isolatedRelease = branch !== 'main';
const repositoryId = 1434437757;
const owner = 'hpoenixf';
const intent = 'release.json';
const qualifyOnly = process.env.FUNDLIX_PUBLICATION_QUALIFY_ONLY === 'true';
const reuseInput = process.env.FUNDLIX_PUBLICATION_REUSE || '';
const databaseReuseInput = process.env.FUNDLIX_PUBLICATION_DATABASE_REUSE || '';
const must = (condition, message) => assert.ok(condition, message);
const hash = (value) => /^[a-f0-9]{40}$/.test(value);
must(!(qualifyOnly && (reuseInput || databaseReuseInput)), 'Conflicting publication modes');
// This mode is GET-only and never creates a tag, release, or asset.
function qualification(mode, candidateCI = null, databaseCI = null, blocker = null) {
  if (!qualifyOnly) return;
  console.log(
    JSON.stringify({
      mode,
      candidateCI,
      ...(databaseCI && { databaseCI }),
      ...(blocker && { blocker })
    })
  );
  process.exit(0);
}
must(hash(sha) && hash(before) && token, 'Missing push identity');
// The two names are aliases for one repository ID, never arbitrary targets.
must(
  eventRepositoryId === String(repositoryId) &&
    eventOwner === owner &&
    ['hpoenixf/open-etf-agent', 'hpoenixf/fundlix'].includes(repo),
  'Wrong push repository'
);
const sameRepository = (value) =>
  value?.id === repositoryId && value.full_name === repo && value.owner?.login === owner;

async function api(path, data, optional = false, method = data ? 'POST' : 'GET') {
  const result = await fetch('https://api.github.com/repos/' + repo + (path ? '/' + path : ''), {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    method,
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
    redirect: 'error'
  });
  if (optional && result.status === 404) return null;
  must(result.ok, path + ': HTTP ' + result.status);
  return result.json();
}
const getFileBytes = async (path, ref, limit = Infinity) => {
  const file = await api('contents/' + path + '?ref=' + ref);
  must(
    file.type === 'file' &&
      file.encoding === 'base64' &&
      typeof file.content === 'string' &&
      file.content.length <= limit * 2,
    'Invalid file ' + path
  );
  const bytes = Buffer.from(file.content, 'base64');
  must(bytes.length <= limit, 'File too large: ' + path);
  return bytes;
};
const getFile = async (path, ref) => JSON.parse((await getFileBytes(path, ref)).toString('utf8'));
const metadata = async (ref) =>
  Object.fromEntries((await api('contents/.github?ref=' + ref)).map((f) => [f.name, f.sha]));
// An owner-approved intent may promote one Linux x64 candidate ZIP.
// No publisher checkout, candidate execution, arbitrary source URL, or archive extraction.
const bundleName = 'fundlix-linux-x64.tar.gz';
const checksumsName = 'SHA256SUMS';
const dig = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sha256 = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && value !== '0'.repeat(64);
const validId = (value) => Number.isSafeInteger(value) && value > 0;
const bundleLimit = 128 * 1024 * 1024;
const zipLimit = bundleLimit + 1024 * 1024;
const checksumBytes = (expected) => Buffer.from(expected + '  ' + bundleName + '\n');
function releaseAssetSpec(request) {
  if (!Object.hasOwn(request, 'deploymentAsset')) return null;
  const spec = request.deploymentAsset;
  must(
    hash(request.candidateSha) &&
      spec &&
      typeof spec === 'object' &&
      Object.keys(spec).length === 2 &&
      validId(spec.artifactId) &&
      sha256(spec.sha256),
    'Invalid deployment asset intent'
  );
  return spec;
}
async function verifyAssets(release, spec, complete) {
  must(validId(release.id), 'Invalid asset release identity');
  const expected = new Map([
    [bundleName, spec.sha256],
    [checksumsName, dig(checksumBytes(spec.sha256))]
  ]);
  const rows = await api('releases/' + release.id + '/assets?per_page=3');
  must(Array.isArray(rows) && rows.length <= expected.size, 'Unexpected release assets');
  const seen = new Set();
  for (const asset of rows) {
    must(
      expected.has(asset.name) &&
        !seen.has(asset.name) &&
        asset.state === 'uploaded' &&
        asset.digest === 'sha256:' + expected.get(asset.name) &&
        Number.isSafeInteger(asset.size) &&
        (asset.name === bundleName
          ? asset.size > 0 && asset.size <= bundleLimit
          : asset.size === checksumBytes(spec.sha256).length),
      'Existing release asset is incomplete or differs; never overwrite'
    );
    seen.add(asset.name);
  }
  must(!complete || seen.size === expected.size, 'Release assets are incomplete');
  return seen;
}
async function candidateArtifact(spec, candidateSha) {
  const artifactPath = 'actions/artifacts/' + spec.artifactId;
  const [artifact, workflow] = await Promise.all([
    api(artifactPath),
    api('actions/workflows/quickstart.yml')
  ]);
  const origin = artifact.workflow_run;
  must(
    artifact.id === spec.artifactId &&
      artifact.expired === false &&
      artifact.name === 'fundlix-release-linux-x64-' + candidateSha &&
      validId(artifact.size_in_bytes) &&
      artifact.size_in_bytes <= zipLimit &&
      typeof artifact.digest === 'string' &&
      artifact.digest.startsWith('sha256:') &&
      sha256(artifact.digest.slice(7)) &&
      validId(origin?.id) &&
      origin.repository_id === repositoryId &&
      origin.head_repository_id === repositoryId &&
      origin.head_branch === branch &&
      origin.head_sha === candidateSha &&
      validId(workflow.id) &&
      workflow.path === '.github/workflows/quickstart.yml',
    'Not the approved candidate artifact'
  );
  const run = await api('actions/runs/' + origin.id);
  must(
    run.id === origin.id &&
      run.workflow_id === workflow.id &&
      (run.event === 'push' || run.event === 'workflow_dispatch') &&
      run.status === 'completed' &&
      run.conclusion === 'success' &&
      run.repository?.id === repositoryId &&
      run.head_repository?.id === repositoryId &&
      run.head_branch === branch &&
      run.head_sha === candidateSha,
    'Candidate artifact must come from successful Stage packaging'
  );
  return { artifactPath, artifact, run };
}

async function fetchCandidateBundle(spec, candidateSha) {
  const { artifactPath, artifact } = await candidateArtifact(spec, candidateSha);
  const redirect = await fetch(
    'https://api.github.com/repos/' + repo + '/' + artifactPath + '/zip',
    {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'manual',
      signal: AbortSignal.timeout(15000)
    }
  );
  must(
    redirect.status === 302 && redirect.headers.get('location'),
    'Candidate artifact download requires Actions read and an unexpired redirect'
  );
  let target;
  try {
    target = new URL(redirect.headers.get('location'));
  } catch {
    throw new Error('Invalid candidate download redirect');
  }
  must(
    target.protocol === 'https:' &&
      !target.username &&
      !target.password &&
      !target.port &&
      !target.hash &&
      (target.hostname === 'results-receiver.actions.githubusercontent.com' ||
        /^[a-z0-9]+\.blob\.core\.windows\.net$/.test(target.hostname)),
    'Unexpected candidate download host'
  );
  let download;
  try {
    // Never forward Authorization to a signed blob address or follow another redirect.
    download = await fetch(target.href, { redirect: 'error', signal: AbortSignal.timeout(45000) });
  } catch {
    throw new Error('Candidate download failed');
  }
  must(download.ok && download.body, 'Candidate download failed');
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of download.body) {
      length += chunk.byteLength;
      if (length > artifact.size_in_bytes) break;
      chunks.push(Buffer.from(chunk));
    }
  } catch {
    throw new Error('Candidate ZIP stream failed');
  }
  must(length <= artifact.size_in_bytes, 'Candidate ZIP exceeded its approved byte bound');
  const zipped = Buffer.concat(chunks, length);
  must(
    length === artifact.size_in_bytes && 'sha256:' + dig(zipped) === artifact.digest,
    'Candidate ZIP digest mismatch'
  );
  const dir = mkdtempSync(join(tmpdir(), 'fundlix-promotion-'));
  try {
    const zip = join(dir, 'candidate.zip');
    writeFileSync(zip, zipped, { mode: 0o600, flag: 'wx' });
    const unzip = (args, maxBuffer) =>
      execFileSync('/usr/bin/unzip', args, {
        maxBuffer,
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { LC_ALL: 'C' }
      });
    const names = unzip(['-Z1', zip], 1024).toString('utf8').split('\n');
    must(names.pop() === '', 'Invalid candidate ZIP entry list');
    names.sort();
    must(
      names.length === 2 && names[0] === checksumsName && names[1] === bundleName,
      'Candidate ZIP must contain only the fixed bundle and checksum'
    );
    const checksum = unzip(['-p', zip, checksumsName], 256);
    must(checksum.equals(checksumBytes(spec.sha256)), 'Candidate checksum differs from Stage');
    const archive = unzip(['-p', zip, bundleName], bundleLimit);
    must(
      archive.length > 2 && archive[0] === 31 && archive[1] === 139 && dig(archive) === spec.sha256,
      'Candidate bundle differs from Stage'
    );
    return new Map([
      [bundleName, archive],
      [checksumsName, checksum]
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Reuse only the same public, immutable candidate and the original Stage package's
// Quickstart run. These are the same three upstream checks required by private freeze.
// Other release qualification (full PostgreSQL, memory, merge metadata) is separate.
async function candidateCI(spec, candidateSha, expected = null) {
  const { run: quickstart } = await candidateArtifact(spec, candidateSha);
  const trusted = (run, file, id, workflowId) =>
    validId(run.id) &&
    (id === null || run.id === id) &&
    run.workflow_id === workflowId &&
    String(run.path).split('@', 1)[0] === '.github/workflows/' + file &&
    ['push', 'workflow_dispatch'].includes(run.event) &&
    run.status === 'completed' &&
    run.conclusion === 'success' &&
    run.repository?.id === repositoryId &&
    run.head_repository?.id === repositoryId &&
    run.head_branch === branch &&
    run.head_sha === candidateSha;
  const verify = async (file, id = null) => {
    const meta = await api('actions/workflows/' + file);
    must(
      validId(meta.id) && meta.path === '.github/workflows/' + file,
      'Invalid candidate CI workflow'
    );
    if (id !== null) {
      const run = await api('actions/runs/' + id);
      must(trusted(run, file, id, meta.id), 'Candidate CI receipt changed');
      return run.id;
    }
    const page = await api(
      'actions/workflows/' +
        file +
        '/runs?branch=' +
        encodeURIComponent(branch) +
        '&head_sha=' +
        candidateSha +
        '&status=success&per_page=50'
    );
    must(
      Array.isArray(page.workflow_runs) && page.workflow_runs.length <= 50,
      'Invalid candidate CI list'
    );
    const run = page.workflow_runs.find((row) => trusted(row, file, null, meta.id));
    must(run, 'Original candidate CI unavailable');
    return run.id;
  };
  if (expected !== null) {
    must(
      expected &&
        typeof expected === 'object' &&
        Object.keys(expected).sort().join(',') === 'candidate,compose,quickstart,verify' &&
        expected.candidate === candidateSha &&
        quickstart.id === expected.quickstart &&
        [expected.verify, expected.quickstart, expected.compose].every(validId),
      'Invalid original candidate CI proof'
    );
  }
  const [verifyId, composeId] = await Promise.all([
    verify('verify.yml', expected?.verify ?? null),
    verify('compose-tryout.yml', expected?.compose ?? null)
  ]);
  return {
    candidate: candidateSha,
    verify: verifyId,
    quickstart: quickstart.id,
    compose: composeId
  };
}

// Independent early qualification is only an owner dispatch of the existing
// full workflow at the exact candidate. A normal main push (partial PG), PR
// merge simulation, or skipped full step may never stand in for evidence.
const databaseLanes = {
  postgres: {
    workflow: 'postgres-runtime.yml',
    required: [
      'Install locked dependencies without lifecycle scripts',
      'Build native ESM artifacts',
      'Require the Linux renderer for the synthetic scan tests',
      'Qualify isolated PostgreSQL 17 with an unprivileged application role',
      'Read the paired project after a clean PostgreSQL restore',
      'Check nonblocking HTTP cancellation and history while locked',
      'Check nonblocking HTTP cancellation while research is running',
      'Check new Owner turns under Admission contention',
      'Check the OpenAI-first route under Admission contention'
    ]
  },
  memory: {
    workflow: 'owner-memory-postgres.yml',
    required: [
      'Run npm ci --ignore-scripts --no-audit --no-fund',
      'Run bash scripts/acceptance/owner-memory-postgres.sh'
    ]
  }
};

async function databaseQualification(lane, candidateSha) {
  const { workflow, required } = databaseLanes[lane];
  const meta = await api('actions/workflows/' + workflow);
  must(
    validId(meta.id) && meta.path === '.github/workflows/' + workflow,
    'Invalid database workflow'
  );
  const page = await api(
    'actions/workflows/' +
      workflow +
      '/runs?branch=' +
      encodeURIComponent(branch) +
      '&head_sha=' +
      candidateSha +
      '&event=workflow_dispatch&per_page=50'
  );
  must(
    Array.isArray(page.workflow_runs) &&
      page.total_count === page.workflow_runs.length &&
      page.total_count <= 50,
    'Incomplete database qualification list'
  );
  const ownerId = 14359427;
  const runs = page.workflow_runs
    .filter(
      (run) =>
        validId(run.id) &&
        validId(run.run_attempt) &&
        run.workflow_id === meta.id &&
        String(run.path).split('@', 1)[0] === '.github/workflows/' + workflow &&
        run.event === 'workflow_dispatch' &&
        run.actor?.id === ownerId &&
        run.triggering_actor?.id === ownerId &&
        run.repository?.id === repositoryId &&
        run.head_repository?.id === repositoryId &&
        run.head_branch === branch &&
        run.head_sha === candidateSha
    )
    .sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt);
  const current = runs[0];
  if (!current) return { proof: null };
  const blocked = (code) => ({ proof: null, blocker: { lane, run: current.id, code } });
  // A newer real failure or active run is not an absent qualification. Preserve
  // its original receipt and do not start a second long test or use an older success.
  if (current.status !== 'completed') return blocked('CANDIDATE_QUALIFICATION_PENDING');
  if (current.conclusion !== 'success') return blocked('CANDIDATE_QUALIFICATION_FAILED');
  const result = await api(
    'actions/runs/' + current.id + '/attempts/' + current.run_attempt + '/jobs?per_page=100'
  );
  must(
    result.total_count === 1 && Array.isArray(result.jobs) && result.jobs.length === 1,
    'Incomplete database qualification job'
  );
  const job = result.jobs[0];
  must(
    validId(job.id) &&
      job.run_id === current.id &&
      job.run_attempt === current.run_attempt &&
      job.head_sha === candidateSha &&
      job.head_branch === branch &&
      job.name === 'postgres' &&
      Array.isArray(job.steps),
    'Wrong database qualification job'
  );
  if (job.status !== 'completed') return blocked('CANDIDATE_QUALIFICATION_PENDING');
  if (job.conclusion !== 'success') return blocked('CANDIDATE_QUALIFICATION_FAILED');
  for (const name of required) {
    const steps = job.steps.filter((step) => step.name === name);
    if (steps.length === 1 && ['failure', 'cancelled', 'timed_out'].includes(steps[0].conclusion))
      return blocked('CANDIDATE_QUALIFICATION_FAILED');
    // A missing or skipped step is not proof; only this lane will run on the merge.
    if (steps.length !== 1 || steps[0].status !== 'completed' || steps[0].conclusion !== 'success')
      return { proof: null };
  }
  return { proof: { run: current.id, attempt: current.run_attempt, job: job.id } };
}

must(sameRepository(await api('')), 'Unexpected repository identity at API target');
const [old, current] = await Promise.all([metadata(before), metadata(sha)]);
// Path filters alone are not proof of intent (e.g. a diff timeout).
if (!current[intent] || current[intent] === old[intent]) {
  qualification('no-new-release');
  console.log('No new release request.');
  process.exit(0);
}
const request = await getFile('.github/' + intent, sha);
const deployment = releaseAssetSpec(request);
const rank = (v) => {
  must(
    typeof v === 'string' && /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(v),
    'Expected a stable x.y.z version'
  );
  return v.split('.').reduce((n, part) => n * 1000000000n + BigInt(part), 0n);
};
// A multi-commit advance can pick up the last release via main even
// though the development tip did not edit the published intent.
const carried = isolatedRelease && deployment && branch !== 'release/' + request.version;
if (carried) {
  const tip = await api('commits/' + sha);
  const parent = tip.parents[0]?.sha;
  const next = branch.slice('release/'.length);
  must(
    tip.sha === sha &&
      hash(parent) &&
      parent !== before &&
      request.publish === true &&
      rank(next) > rank(request.version) &&
      (await getFile('package.json', sha)).version === next &&
      (await metadata(parent))[intent] === current[intent],
    'Unexpected cross-version release intent'
  );
}
if (carried || (!isolatedRelease && Object.hasOwn(request, 'candidateSha'))) {
  // The back-merge carries an already published intent; main must
  // neither recreate its release nor move its tag to the merge.
  must(
    typeof request.version === 'string' &&
      /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(request.version) &&
      hash(request.candidateSha),
    'Invalid back-merge release intent'
  );
  const backTag = 'v' + request.version;
  const published = await api('releases/tags/' + backTag);
  const tagged = (await api('commits/' + backTag)).sha;
  must(
    published.tag_name === backTag &&
      published.published_at &&
      !published.draft &&
      !published.prerelease &&
      published.body === request.notes &&
      hash(tagged),
    'Back-merge only an already published release'
  );
  if (carried)
    must(
      (await metadata(tagged))[intent] === current[intent],
      'Inherited intent differs from the published tag'
    );
  const ancestry = await api('compare/' + tagged + '...' + sha);
  must(ancestry.merge_base_commit?.sha === tagged, 'Published tag is not in this back-merge');
  if (deployment) await verifyAssets(published, deployment, true);
  qualification('no-new-release');
  console.log('Already published from its release branch: ' + backTag);
  process.exit(0);
}
must(
  hash(current.workflows) && current.workflows === old.workflows,
  'Merge workflow changes separately'
);
const commit = await api('commits/' + sha);
must(commit.sha === sha && commit.parents[0]?.sha === before, 'Not one authorized branch merge');
const prs = (await api('commits/' + sha + '/pulls')).filter((p) => p.merge_commit_sha === sha);
must(prs.length === 1 && Number.isSafeInteger(prs[0].number), 'Expected one merged PR');
const pr = await api('pulls/' + prs[0].number);
must(
  pr.merged &&
    pr.merge_commit_sha === sha &&
    pr.base.ref === branch &&
    sameRepository(pr.base.repo) &&
    sameRepository(pr.head.repo) &&
    pr.merged_by?.login === owner &&
    hash(pr.head.sha),
  'Expected owner-approved merge'
);
must((await metadata(pr.head.sha))[intent] === current[intent], 'Release request changed');
const { version, notes, publish, candidateSha } = request;
const hasEval = Object.hasOwn(request, 'evalGate');
const hasPgChoice = Object.hasOwn(request, 'fullPgTest');
must(
  !hasPgChoice || (isolatedRelease && deployment && typeof request.fullPgTest === 'boolean'),
  'Invalid PostgreSQL test choice'
);
must(!deployment || isolatedRelease, 'Deployment promotion requires its release branch');
must(
  publish === true &&
    Object.keys(request).length ===
      3 + Number(hasEval) + Number(isolatedRelease) + Number(Boolean(deployment)) + Number(hasPgChoice) &&
    typeof notes === 'string' &&
    notes.trim() &&
    notes.length <= 50000,
  'Invalid release request'
);
if (isolatedRelease) {
  // Stage assesses this exact first parent. The only change allowed
  // in the owner-approved publication merge is the intent and the two
  // release-list sections. They may have any row count or order. The
  // protected Publisher validates each release tag and link.
  must(
    branch === 'release/' + version && candidateSha === before,
    'Release branch or tested candidate does not match this merge'
  );
  const candidate = await api('commits/' + candidateSha);
  must(candidate.sha === candidateSha, 'Unexpected Stage candidate');
  const [testedTree, publishTree] = await Promise.all([
    api('git/trees/' + candidate.commit.tree.sha + '?recursive=1'),
    api('git/trees/' + commit.commit.tree.sha + '?recursive=1')
  ]);
  const readmes = [
    ['README.md', '**Three recent GitHub releases**'],
    ['README.zh-CN.md', '**最近三个 GitHub 正式发布**']
  ];
  const allowed = new Set(['.github/' + intent, ...readmes.map(([path]) => path)]);
  const stripReleaseList = (bytes, heading) => {
    const body = bytes.toString('utf8');
    const start = body.indexOf('\n' + heading + '\n\n');
    must(
      start >= 0 && start === body.lastIndexOf('\n' + heading + '\n\n'),
      'Expected one bilingual release block'
    );
    const from = start + heading.length + 3;
    const to = body.indexOf('\n\n', from);
    must(to > from, 'Missing bilingual release rows');
    return body.slice(0, from) + body.slice(to);
  };
  for (const [path, heading] of readmes) {
    const [oldReadme, newReadme, approvedReadme] = await Promise.all([
      getFileBytes(path, before, 65536),
      getFileBytes(path, sha, 65536),
      getFileBytes(path, pr.head.sha, 65536)
    ]);
    must(
      newReadme.equals(approvedReadme) &&
        stripReleaseList(oldReadme, heading) === stripReleaseList(newReadme, heading),
      'Publication merge changed more than the bilingual release list'
    );
  }
  const contentTree = (response, expectedSha) => {
    must(
      response.sha === expectedSha && response.truncated === false && Array.isArray(response.tree),
      'Cannot compare a partial candidate tree'
    );
    return Object.fromEntries(
      response.tree
        .filter((file) => file.type !== 'tree' && !allowed.has(file.path))
        .map((file) => [file.path, [file.type, file.mode, file.sha]])
    );
  };
  must(
    isDeepStrictEqual(
      contentTree(testedTree, candidate.commit.tree.sha),
      contentTree(publishTree, commit.commit.tree.sha)
    ),
    'Publication merge changed a tested file'
  );
}
const previousVersion = (await getFile('package.json', before)).version;
must(
  rank(version) >= rank(previousVersion) &&
    (await getFile('package.json', sha)).version === version,
  'Expected matching release version'
);
if (version === previousVersion && !isolatedRelease) {
  // A prior approved release request may have merged its version bump
  // without publishing (for example, after cancelled CI). The new
  // intent still needs a distinct owner-approved merge. Downstream
  // checks still enforce increasing published versions and fixed tags.
  must(hash(old[intent]), 'Expected a prior release request for recovery');
  const previousRequest = await getFile('.github/' + intent, before);
  must(
    previousRequest.publish === true && previousRequest.version === version,
    'Prior release request does not match the recovery version'
  );
  must(
    !Object.hasOwn(previousRequest, 'evalGate') || hasEval,
    'Do not remove the Eval gate in a recovery intent'
  );
}
if (isolatedRelease) must(previousVersion === version, 'Stage tested a different version');
const lock = await getFile('package-lock.json', sha);
must(
  lock.version === version && lock.packages?.['']?.version === version,
  'Expected both package-lock.json root versions to match'
);

// Strictly optional, using redacted, owner-attested evidence only. The
// checked-in workflow never calls Fundlix, Eval, or a model provider.
if (hasEval) {
  const fail = (condition, reason) => must(condition, 'Eval gate: ' + reason);
  const sha256 = (value) =>
    typeof value === 'string' &&
    value.length === 64 &&
    /^[a-f0-9]{64}$/.test(value) &&
    value !== '0'.repeat(64);
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const fields = (object, ...keys) =>
    object &&
    typeof object === 'object' &&
    !Array.isArray(object) &&
    Object.keys(object).length === keys.length &&
    keys.every((key) => Object.hasOwn(object, key));
  fail(
    fields(request.evalGate, 'receiptSha256') && sha256(request.evalGate.receiptSha256),
    'expected a SHA-256 pinned receipt'
  );
  const planPath = '.github/eval-release/v' + version + '.plan.json';
  const receiptPath = '.github/eval-release/v' + version + '.receipt.json';
  const [planBytes, receiptBytes, approvedBytes] = await Promise.all([
    getFileBytes(planPath, before, 32768),
    getFileBytes(receiptPath, sha, 32768),
    getFileBytes(receiptPath, pr.head.sha, 32768)
  ]);
  fail(
    digest(receiptBytes) === request.evalGate.receiptSha256 && receiptBytes.equals(approvedBytes),
    'receipt differs from the approved intent or PR'
  );
  const plan = JSON.parse(planBytes.toString('utf8'));
  // The base commit freezes the source pins, complete cohort and pass threshold.
  const { questionCount, minPassRateBps, minQualified, caseIds } = plan;
  fail(
    fields(
      plan,
      'schema',
      'version',
      'candidateSha',
      'evalCommit',
      'casebookSha256',
      'questionCount',
      'minPassRateBps',
      'minQualified',
      'caseIds'
    ) &&
      plan.schema === 'fundlix-eval-release-plan@2' &&
      plan.version === version &&
      [plan.candidateSha, plan.evalCommit].every(
        (x) => typeof x === 'string' && hash(x) && x !== '0'.repeat(40)
      ) &&
      sha256(plan.casebookSha256) &&
      [10, 20, 30].includes(questionCount) &&
      Number.isInteger(minPassRateBps) &&
      minPassRateBps >= 9000 &&
      minPassRateBps <= 10000 &&
      minQualified === Math.ceil((questionCount * minPassRateBps) / 10000) &&
      Array.isArray(caseIds) &&
      caseIds.length === questionCount &&
      new Set(caseIds).size === questionCount &&
      caseIds.every((id) => typeof id === 'string' && id.trim().length > 0),
    'missing or unsupported pre-registered plan'
  );
  const expected = new Set(caseIds);
  const receipt = JSON.parse(receiptBytes.toString('utf8'));
  fail(
    fields(receipt, 'schema', 'source', 'planSha256', 'results') &&
      receipt.schema === 'fundlix-eval-release-receipt@1' &&
      receipt.source === 'owner-attested-live-cli-originals' &&
      receipt.planSha256 === digest(planBytes) &&
      Array.isArray(receipt.results) &&
      receipt.results.length === expected.size,
    'incomplete originals from the registered plan'
  );
  let passed = 0;
  const runs = new Set();
  for (const row of receipt.results) {
    fail(
      fields(row, 'caseId', 'runCommitment', 'originalAnswerCommitment', 'passed') &&
        expected.delete(row.caseId) &&
        sha256(row.runCommitment) &&
        !runs.has(row.runCommitment) &&
        sha256(row.originalAnswerCommitment) &&
        typeof row.passed === 'boolean',
      'unknown, duplicate, or uncommitted original'
    );
    runs.add(row.runCommitment);
    if (row.passed) passed++;
  }
  fail(passed >= minQualified, 'below frozen threshold');

  const nonRuntime = new Set([
    '.github/release.json',
    planPath,
    receiptPath,
    'package.json',
    'package-lock.json',
    'README.md',
    'README.zh-CN.md',
    'docs/assets/module-map.svg',
    'docs/assets/module-map.zh-CN.svg',
    'docs/module-status.json',
    'docs/module-status.md',
    'docs/module-status.zh-CN.md',
    'docs/verification/README.md',
    'docs/verification/README.zh-CN.md'
  ]);
  async function sourceTree(ref, record) {
    const actual = record ?? (await api('commits/' + ref));
    const tree = actual.commit?.tree?.sha;
    fail(
      actual.sha === ref && typeof tree === 'string' && tree.length === 40 && hash(tree),
      'invalid candidate tree'
    );
    const result = await api('git/trees/' + tree + '?recursive=1');
    fail(
      result.sha === tree && result.truncated === false && Array.isArray(result.tree),
      'incomplete source tree'
    );
    for (const path of ['package.json', 'package-lock.json']) {
      fail(
        result.tree.some(
          (file) => file.path === path && file.type === 'blob' && file.mode === '100644'
        ),
        'non-regular package metadata: ' + path
      );
    }
    return Object.fromEntries(
      result.tree
        .filter((file) => file.type !== 'tree' && !nonRuntime.has(file.path))
        .map((file) => [file.path, [file.type, file.mode, file.sha]])
    );
  }
  const [currentTree, candidateTree, packageNow, packageTested, lockTested, carriedPlan] =
    await Promise.all([
      sourceTree(sha, commit),
      sourceTree(plan.candidateSha),
      getFile('package.json', sha),
      getFile('package.json', plan.candidateSha),
      getFile('package-lock.json', plan.candidateSha),
      getFileBytes(planPath, sha, 32768)
    ]);
  fail(carriedPlan.equals(planBytes), 'plan changed in the release merge');
  // Only exact public release metadata and root package versions may
  // differ between the tested candidate and the actual merged tree.
  const normalizePackage = ({ version: _version, ...rest }) => rest;
  const normalizeLock = (value) => ({
    ...normalizePackage(value),
    packages: { ...value.packages, '': normalizePackage(value.packages['']) }
  });
  fail(
    isDeepStrictEqual(currentTree, candidateTree) &&
      isDeepStrictEqual(normalizePackage(packageNow), normalizePackage(packageTested)) &&
      isDeepStrictEqual(normalizeLock(lock), normalizeLock(lockTested)),
    'release execution inputs differ from the assessed candidate'
  );
  console.log(
    'Eval gate: validated owner attestation; ' + passed + '/' + questionCount + ' passes.'
  );
}

if (qualifyOnly) {
  let proof = null;
  let databaseCI = null;
  if (deployment && isolatedRelease) {
    // Original core CI and each early DB lane are separate read-only receipts.
    // Missing or unavailable proof falls back to the original actual tests.
    const [core, postgres, memory] = await Promise.all([
      candidateCI(deployment, candidateSha).catch(() => null),
      databaseQualification('postgres', candidateSha).catch(() => ({ unavailable: true })),
      databaseQualification('memory', candidateSha).catch(() => ({ proof: null }))
    ]);
    const blocker = postgres.blocker || memory.blocker;
    if (blocker) qualification('candidate-ci-blocked', null, null, blocker);
    proof = core;
    // A waiver is distinct from a successful run. An unreadable list still falls back to CI.
    const pg = postgres.proof || (request.fullPgTest === false && !postgres.unavailable ? 'owner-waived' : null);
    if (pg || memory.proof)
      databaseCI = { candidate: candidateSha, postgres: pg, memory: memory.proof };
  }
  qualification(proof ? 'reuse-candidate-ci' : 'full-ci', proof, databaseCI);
}
if (reuseInput) {
  must(deployment && isolatedRelease, 'CI reuse requires an isolated deployment asset');
  const proof = JSON.parse(reuseInput);
  must(proof !== null, 'Missing original candidate CI proof');
  await candidateCI(deployment, candidateSha, proof);
}
if (databaseReuseInput) {
  must(deployment && isolatedRelease, 'Database CI reuse requires an isolated deployment asset');
  const proof = JSON.parse(databaseReuseInput);
  must(
    proof &&
      typeof proof === 'object' &&
      Object.keys(proof).sort().join(',') === 'candidate,memory,postgres' &&
      proof.candidate === candidateSha &&
      (proof.postgres || proof.memory),
    'Invalid candidate database proof'
  );
  for (const lane of Object.keys(databaseLanes)) {
    if (proof[lane] === null) continue;
    if (lane === 'postgres' && proof.postgres === 'owner-waived') {
      must(request.fullPgTest === false, 'Missing owner PostgreSQL waiver');
      const current = await databaseQualification(lane, candidateSha);
      must(!current.blocker, 'PostgreSQL qualification pending or failed');
      continue;
    }
    must(
      proof[lane] &&
        typeof proof[lane] === 'object' &&
        Object.keys(proof[lane]).sort().join(',') === 'attempt,job,run' &&
        Object.values(proof[lane]).every(validId),
      'Invalid database qualification identity'
    );
    const current = await databaseQualification(lane, candidateSha);
    must(
      !current.blocker && isDeepStrictEqual(current.proof, proof[lane]),
      'Candidate database qualification changed'
    );
  }
}

const tag = 'v' + version;
const tagPath = 'git/ref/tags/' + tag;
async function checkedTag() {
  const ref = await api(tagPath, undefined, true);
  if (!ref) return false;
  let obj = ref.object;
  if (obj.type === 'tag' && hash(obj.sha)) obj = (await api('git/tags/' + obj.sha)).object;
  must(
    ref.ref === 'refs/tags/' + tag && obj.type === 'commit' && obj.sha === sha,
    'Existing tag points elsewhere; never move it'
  );
  return true;
}
// Listing includes drafts, unlike the lookup by public tag.
async function existing() {
  const matches = [];
  for (let page = 1; ; page++) {
    const batch = await api('releases?per_page=100&page=' + page);
    matches.push(...batch.filter((r) => r.tag_name === tag));
    if (batch.length < 100) break;
  }
  must(matches.length <= 1, 'Ambiguous existing releases');
  return matches[0];
}
async function verifyRelease(release) {
  // GitHub ignores target_commitish for existing tags. Verify the Git ref itself.
  must(
    release?.tag_name === tag &&
      release.name === tag &&
      release.body === notes &&
      release.draft === false &&
      release.prerelease === false &&
      release.published_at &&
      (await checkedTag()),
    'Release or tag missing or inconsistent; refuse to overwrite'
  );
  if (deployment) await verifyAssets(release, deployment, true);
  console.log('Verified ' + tag + ' at ' + sha);
}
async function stillCurrent(tagVerified = false) {
  must(
    (await api('git/ref/heads/' + branch)).object.sha === sha,
    tagVerified
      ? 'Superseded release branch; review partial tag ' +
          tag +
          ' at ' +
          sha +
          ' manually. Never retag.'
      : 'Superseded release commit'
  );
  const latest = (await api('releases/latest')).tag_name;
  must(latest.startsWith('v') && rank(latest.slice(1)) < rank(version), 'Not a newer release');
}
// A POST may have succeeded even if its response was lost. Reconcile
// with fresh reads; never blindly retry, patch, delete or force a ref.
async function writeOnce(write, verify) {
  let failure;
  try {
    await write();
  } catch (error) {
    failure = error;
  }
  try {
    return await verify();
  } catch (error) {
    throw failure ?? error;
  }
}
const createOnce = (path, data, verify) => writeOnce(() => api(path, data), verify);
async function requireDraft(id, afterCreate = false) {
  let draft = await existing();
  // Only the first list after a single draft POST can lag. Never retry a
  // write, an API error, an ambiguous list or a visible mismatch.
  if (afterCreate) {
    for (const ms of [1000, 2000, 4000]) {
      if (draft !== undefined) break;
      await new Promise((resolve) => setTimeout(resolve, ms));
      draft = await existing();
    }
    must(draft !== undefined, 'Draft not visible after creation');
  }
  must(
    draft?.tag_name === tag &&
      draft.name === tag &&
      draft.body === notes &&
      draft.draft === true &&
      draft.prerelease === false &&
      validId(draft.id) &&
      (id === undefined || draft.id === id) &&
      (await checkedTag()),
    'Existing draft differs from this approved release'
  );
  return draft;
}
async function promoteDeployment(prior) {
  if (prior) {
    const draft = await requireDraft(prior.id);
    await verifyAssets(draft, deployment, false);
  }
  // Before any new tag or release write: prove workflow origin and exact Stage bytes.
  const files = await fetchCandidateBundle(deployment, candidateSha);
  if (!(await checkedTag())) {
    await stillCurrent();
    await createOnce('git/refs', { ref: 'refs/tags/' + tag, sha }, async () =>
      must(await checkedTag(), 'Tag not visible after write')
    );
  }
  await stillCurrent(true);
  const draft = prior
    ? await requireDraft(prior.id)
    : await createOnce(
        'releases',
        {
          tag_name: tag,
          target_commitish: sha,
          name: tag,
          body: notes,
          draft: true,
          prerelease: false,
          generate_release_notes: false
        },
        () => requireDraft(undefined, true)
      );
  for (const [name, bytes] of files) {
    await stillCurrent(true);
    const seen = await verifyAssets(await requireDraft(draft.id), deployment, false);
    if (seen.has(name)) continue;
    await writeOnce(
      async () => {
        const url =
          'https://uploads.github.com/repos/' +
          repo +
          '/releases/' +
          draft.id +
          '/assets?name=' +
          encodeURIComponent(name);
        const res = await fetch(url, {
          method: 'POST',
          body: bytes,
          redirect: 'error',
          signal: AbortSignal.timeout(45000),
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }
        });
        must(res.ok, 'Release asset upload failed: HTTP ' + res.status);
      },
      async () =>
        must(
          (await verifyAssets(await requireDraft(draft.id), deployment, false)).has(name),
          'Release asset was not verified after upload'
        )
    );
  }
  await stillCurrent(true);
  await verifyAssets(await requireDraft(draft.id), deployment, true);
  await writeOnce(
    () => api('releases/' + draft.id, { draft: false }, false, 'PATCH'),
    async () => {
      const published = await api('releases/tags/' + tag);
      must(published?.id === draft.id, 'Published release changed identity');
      await verifyRelease(published);
    }
  );
}
const prior = await existing();
if (deployment && (!prior || prior.draft)) {
  await promoteDeployment(prior);
} else if (prior) {
  await verifyRelease(prior);
} else {
  if (!(await checkedTag())) {
    await stillCurrent();
    await createOnce('git/refs', { ref: 'refs/tags/' + tag, sha }, async () =>
      must(await checkedTag(), 'Tag not visible after write')
    );
  }
  await stillCurrent(true);
  must(await checkedTag(), 'Tag disappeared');
  await createOnce(
    'releases',
    {
      tag_name: tag,
      target_commitish: sha,
      name: tag,
      body: notes,
      draft: false,
      prerelease: false,
      generate_release_notes: false
    },
    async () => verifyRelease(await api('releases/tags/' + tag))
  );
}
