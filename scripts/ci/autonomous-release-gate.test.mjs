import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assertReleasePolicy, REQUIRED, REPO, ENV, RULESET, verifyLive} from './autonomous-release-gate.mjs';
const SHA = 'a'.repeat(40);
// Job destination shape is verified against actual CircleCI statuses on main.
const WORKFLOW = '49ccea43-060d-4fcb-b0fe-a1229ceb7512';
const JOB = 'fa56472c-4a4b-4348-bda2-ef4cbbd1be9d';
const CIRCLE_URL = 'https://app.circleci.com/workflow/' + WORKFLOW + '/job/' + JOB;
function fixture() {
  return {
    repo: REPO, expectedSha: SHA, dispatchSha: SHA,
    branch: {name: 'main', protected: true, commit: {sha: SHA}},
    ruleset: {id: RULESET, name: 'main-no-direct-push', enforcement: 'active',
      conditions: {ref_name: {include: ['refs/heads/main']}},
      bypass_actors: [], rules: [{type: 'pull_request'}]},
    environment: {name: ENV,
      deployment_branch_policy: {protected_branches: true, custom_branch_policies: false},
      protection_rules: []},
    statuses: {total_count: 7,
      statuses: REQUIRED.map(context => ({context, state: 'success', target_url: CIRCLE_URL}))},
  };
}
const OWNER_REVIEW = () => ({type: 'required_reviewers', prevent_self_review: true,
  reviewers: [{type: 'User', reviewer: {login: 'Z-kie'}}]});
function rejects(change, why) {const x=fixture();change(x);assert.throws(() => assertReleasePolicy(x), why);}

test('accepts exact main SHA, protected branch, no human gate and all seven successful jobs', () => {
  assert.deepEqual(assertReleasePolicy(fixture()), {sha: SHA, checks: 7, environment: ENV});
});
test('preserves legacy CircleCI URL support from main without accepting mixed formats', () => {
  const x = fixture();
  const legacyURL = 'https://circleci.com/gh/undone0603/authichain-unified/2914';
  for (const status of x.statuses.statuses) status.target_url = legacyURL;
  assert.equal(assertReleasePolicy(x).checks, 7);
  x.statuses.statuses[0].target_url = CIRCLE_URL;
  assert.throws(() => assertReleasePolicy(x), /mixed CircleCI workflows/);
});
test('accepts the current CircleCI app job format from main', () => {
  const x = fixture();
  const currentMainJob = 'https://app.circleci.com/workflow/e99fd4ba-7989-4a70-978b-d54f184a9e18/job/87f65d57-d79f-4b16-bc74-bc212fb2c9ea';
  for (const status of x.statuses.statuses) status.target_url = currentMainJob;
  assert.equal(assertReleasePolicy(x).checks, 7);
});
test('rejects wrong repository, malformed SHA, dispatch mismatch and stale main', () => {
  rejects(x => x.repo = 'someone/else', /wrong repository/);
  rejects(x => x.expectedSha = 'invalid', /SHA mismatch/);
  rejects(x => x.dispatchSha = 'b'.repeat(40), /SHA mismatch/);
  rejects(x => x.branch.commit.sha = 'b'.repeat(40), /main has moved/);
  rejects(x => x.branch.protected = false, /not protected/);
});
test('accepts ancestor match when live main is ahead and SHA_MATCH_PATH is ancestor', () => {
  const x = fixture();
  x.shaMatchPath = 'ancestor';
  x.dispatchSha = 'b'.repeat(40);
  x.branch.commit.sha = 'b'.repeat(40);
  assert.deepEqual(assertReleasePolicy(x), {sha: SHA, checks: 7, environment: ENV});
});
test('ancestor path still requires all seven CircleCI jobs on expected_sha', () => {
  const x = fixture();
  x.shaMatchPath = 'ancestor';
  x.dispatchSha = 'b'.repeat(40);
  x.branch.commit.sha = 'b'.repeat(40);
  x.statuses.statuses[0].state = 'pending';
  assert.throws(() => assertReleasePolicy(x), /test-workers/);
});
test('ancestor path rejects when expected_sha is still live main HEAD', () => {
  const x = fixture();
  x.shaMatchPath = 'ancestor';
  assert.throws(() => assertReleasePolicy(x), /behind main HEAD/);
});
test('ancestor path rejects when dispatch SHA is not live main HEAD', () => {
  const x = fixture();
  x.shaMatchPath = 'ancestor';
  x.dispatchSha = 'c'.repeat(40);
  x.branch.commit.sha = 'b'.repeat(40);
  assert.throws(() => assertReleasePolicy(x), /dispatch not from current main/);
});
test('unknown SHA match path is rejected', () => {
  rejects(x => x.shaMatchPath = 'maybe', /unknown SHA match path/);
});
test('requires active main PR ruleset with no explicit bypass actor', () => {
  rejects(x => x.ruleset.enforcement = 'disabled', /ruleset/);
  rejects(x => x.ruleset.conditions.ref_name.include = ['refs/heads/dev'], /ruleset/);
  rejects(x => x.ruleset.rules = [], /ruleset/);
  rejects(x => x.ruleset.bypass_actors = [{actor_id: 1}], /ruleset/);
});
test('requires the exact environment and protected branch restrictions', () => {
  rejects(x => x.environment = null, /environment/);
  rejects(x => x.environment.name = 'Production', /environment/);
  rejects(x => x.environment.deployment_branch_policy.protected_branches = false, /environment/);
  rejects(x => x.environment.deployment_branch_policy.custom_branch_policies = true, /environment/);
  rejects(x => x.environment.protection_rules = [{type: 'required_reviewers'}], /environment/);
  rejects(x => x.environment.protection_rules = [{type: 'wait_timer'}], /environment/);
  // Owner-chosen human gate (2026-11-25): one named reviewer who is not the dispatcher.
  const reviewed = fixture();
  reviewed.environment.protection_rules = [{type: 'branch_policy'}, OWNER_REVIEW()];
  assert.deepEqual(assertReleasePolicy(reviewed), {sha: SHA, checks: 7, environment: ENV});
  rejects(x => x.environment.protection_rules = [{...OWNER_REVIEW(), reviewers: []}], /environment/);
  rejects(x => x.environment.protection_rules = [{...OWNER_REVIEW(), prevent_self_review: false}], /environment/);
  rejects(x => x.environment.protection_rules = [{...OWNER_REVIEW(), prevent_self_review: undefined}], /environment/);
  rejects(x => x.environment.protection_rules = [OWNER_REVIEW(), OWNER_REVIEW()], /environment/);
  rejects(x => x.environment.protection_rules = [OWNER_REVIEW(), {type: 'wait_timer', wait_timer: 0}], /environment/);
  rejects(x => x.environment.protection_rules = [{type: 'branch_policy'}, OWNER_REVIEW(), {type: 'custom'}], /environment/);
  // GitHub API echo of protected_branches — must still pass.
  const withBranchPolicy = fixture();
  withBranchPolicy.environment.protection_rules = [{type: 'branch_policy'}];
  assert.deepEqual(assertReleasePolicy(withBranchPolicy), {sha: SHA, checks: 7, environment: ENV});
  rejects(x => x.environment.protection_rules = [{type: 'branch_policy'}, {type: 'wait_timer'}], /environment/);
});
test('fails when any required status is absent, failed, pending or has a fake destination', () => {
  rejects(x => {x.statuses.statuses.pop();x.statuses.total_count = 6;}, /status evidence/);
  rejects(x => {x.statuses.statuses[0].state = 'pending';}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].state = 'failure';}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].target_url = CIRCLE_URL.replace('app.circleci.com', 'app.circleci.com.evil.test');}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].target_url = URL + '/evil';}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].target_url = 'https://circleci.com/gh/undone0603/authichain-unified/2914/extra';}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].target_url = 'https://circleci.com/gh/other-owner/authichain-unified/2914';}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].target_url = 'https://circleci.com/gh/undone0603/authichain-unified/2914';}, /mixed CircleCI workflows/);
  rejects(x => {x.statuses.statuses[0].target_url = CIRCLE_URL.replace('/job/', '/task/');}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].target_url = CIRCLE_URL.replace(JOB, 'invalid-uuid');}, /test-workers/);
  rejects(x => {x.statuses.statuses[0].target_url = CIRCLE_URL.replace(WORKFLOW, '11111111-2222-3333-4444-555555555555');}, /mixed CircleCI workflows/);
  rejects(x => {x.statuses.total_count = 101;}, /status evidence/);
});
test('newest status for each context wins over previously green result', () => {
  rejects(x => {x.statuses.statuses.unshift({...x.statuses.statuses[0], state: 'pending'});
    x.statuses.total_count += 1;}, /test-workers/);
});
test('read-only live verifier accepts only four scoped GitHub reads', async () => {
  const x = fixture(), paths=[];
  const responses = {'/branches/main':x.branch,
    ['/rulesets/' + RULESET]:x.ruleset,
    ['/environments/' + ENV]:x.environment,
    ['/commits/' + SHA + '/status?per_page=100']:x.statuses};
  const fakeFetch = async url => {const path = url.replace('https://api.github.com/repos/' + REPO, '');
    paths.push(path);return {ok:true,json:async()=>responses[path]};};
  assert.equal((await verifyLive({GH_TOKEN:'test-token',REPOSITORY:REPO,TARGET_SHA:SHA,DISPATCH_SHA:SHA},fakeFetch)).checks,7);
  assert.equal(paths.length,4);
  assert(paths.every(p => p in responses));
});

test('live verifier honors an explicit protected deployment environment override', async () => {
  const x = fixture();
  const name = 'production-cloudflare-edge-router';
  x.environment.name = name;
  const paths = [];
  const responses = {'/branches/main':x.branch,
    ['/rulesets/' + RULESET]:x.ruleset,
    ['/environments/' + name]:x.environment,
    ['/commits/' + SHA + '/status?per_page=100']:x.statuses};
  const fakeFetch = async url => {
    const path = url.replace('https://api.github.com/repos/' + REPO, '');
    paths.push(path);
    return {ok:true,json:async()=>responses[path]};
  };
  const result = await verifyLive({GH_TOKEN:'token',REPOSITORY:REPO,TARGET_SHA:SHA,
    DISPATCH_SHA:SHA,RELEASE_ENVIRONMENT:name},fakeFetch);
  assert.equal(result.environment, name);
  assert(paths.includes('/environments/' + name));
});

test('missing GitHub response rejects the release before deployment', async () => {
  await assert.rejects(verifyLive({GH_TOKEN:'token',REPOSITORY:REPO,TARGET_SHA:SHA,DISPATCH_SHA:SHA},
    async()=>({ok:false,status:404})),/HTTP 404/);
});

test('payment Worker edge release remains manual-only, SHA-pinned and policy-protected', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/deploy-authichain-edge-router.yml', import.meta.url),
    'utf8'
  );
  assert.match(workflow, /^on:\n  workflow_dispatch:\n    inputs:\n      expected_sha:/m);
  assert.doesNotMatch(workflow, /^  push:/m);
  assert.match(workflow, /if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment:\s*\n\s+name: production-cloudflare-edge-router/);
  assert.match(workflow, /TARGET_SHA: \$\{\{ inputs\.expected_sha \}\}/);
  assert.match(workflow, /DISPATCH_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /RELEASE_ENVIRONMENT: production-cloudflare-edge-router/);
  assert.match(workflow, /runs-on: \[self-hosted, Linux, ARM64, authichain-deploy\]/);
  assert.match(workflow, /pnpm install --frozen-lockfile --prefer-offline/);
  assert.doesNotMatch(workflow, /minimumReleaseAge=0|no-frozen-lockfile/);
  assert.match(workflow, /test "\$\(git rev-parse HEAD\)" = "\$TARGET_SHA"/);
  assert.match(workflow, /node --test scripts\/ci\/autonomous-release-gate\.test\.mjs/);
  assert.match(workflow, /node scripts\/ci\/autonomous-release-gate\.mjs/);
  assert.match(workflow, /persist-credentials: false/);
  // Payment Worker releases must not inherit broad repository token aliases.
  assert.match(workflow, /CF_TOKEN: \$\{\{ secrets\.[A-Z0-9_]+ \}\}/);
  assert.match(workflow, /CF_ACCOUNT: \$\{\{ secrets\.[A-Z0-9_]+ \}\}/);
  assert.doesNotMatch(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(workflow, /secrets\.CLOUDFLARE_ACCOUNT_ID/);
  assert.ok(
    workflow.indexOf('node scripts/ci/autonomous-release-gate.mjs') <
      workflow.indexOf('Record live version (rollback target)'),
    'policy must pass before any production upload or promotion'
  );
  const publish = workflow.slice(
    workflow.indexOf('      - name: Publish authichain-edge-router'),
    workflow.indexOf('      - name: Smoke JWKS current + retired kids')
  );
  const guards = [...publish.matchAll(/node \.\.\/scripts\/ci\/autonomous-release-gate\.mjs/g)]
    .map(match => match.index);
  assert.equal(guards.length, 2, 're-check exact main before upload and before promotion');
  const upload = publish.indexOf('upload-worker-version.mjs authichain-edge-router');
  const promotion = publish.indexOf('promote-worker-version.mjs authichain-edge-router');
  assert.ok(guards[0] < upload && upload < guards[1] && guards[1] < promotion,
    'slow upload must not permit an unapproved newer main SHA to be published');

});

test('live verifier on ancestor path still reads CircleCI statuses for expected_sha', async () => {
  const x = fixture();
  x.branch.commit.sha = 'b'.repeat(40);
  const paths=[];
  const responses = {'/branches/main':x.branch,
    ['/rulesets/' + RULESET]:x.ruleset,
    ['/environments/' + ENV]:x.environment,
    ['/commits/' + SHA + '/status?per_page=100']:x.statuses};
  const fakeFetch = async url => {const path = url.replace('https://api.github.com/repos/' + REPO, '');
    paths.push(path);return {ok:true,json:async()=>responses[path]};};
  assert.equal((await verifyLive({GH_TOKEN:'test-token',REPOSITORY:REPO,TARGET_SHA:SHA,
    DISPATCH_SHA:'b'.repeat(40),SHA_MATCH_PATH:'ancestor'},fakeFetch)).checks,7);
  assert.equal(paths.filter(p => p.startsWith('/commits/')).join(),
    '/commits/' + SHA + '/status?per_page=100');
});


function candidateFixture() {
  const x = fixture();
  x.statuses.statuses = REQUIRED
    .filter(context => context !== 'ci/circleci: main-quality-gate')
    .map(context => ({context, state: 'success', target_url: CIRCLE_URL}));
  x.statuses.statuses.push(
    {context: 'ci/circleci: runtime-db-attestation-postgres', state: 'success', target_url: CIRCLE_URL},
    {context: 'ci/circleci: authichain-quality-gate', state: 'success', target_url: CIRCLE_URL},
  );
  x.statuses.total_count = x.statuses.statuses.length;
  return x;
}

test('candidate gate accepts exact protected main with shared, database and AuthiChain quality checks', () => {
  const x = candidateFixture();
  assert.deepEqual(assertReleasePolicy({...x, candidate: true}), {
    sha: SHA, checks: 8, environment: ENV,
  });
  assert.throws(() => assertReleasePolicy(x), /main-quality-gate/);
  assert.throws(() => assertReleasePolicy({...x, candidate: true, shaMatchPath: 'ancestor'}),
    /candidate requires current protected main/);
});

test('candidate gate independently requires both runtime database and AuthiChain product checks', () => {
  for (const context of [
    'ci/circleci: runtime-db-attestation-postgres',
    'ci/circleci: authichain-quality-gate',
  ]) {
    const x = candidateFixture();
    // Keep the response complete while removing the specific required context.
    x.statuses.statuses.find(status => status.context === context).context = 'ci/unrelated';
    assert.throws(() => assertReleasePolicy({...x, candidate: true}), new RegExp(context.replaceAll("-", "\\-")));
  }
});

test('candidate gate rejects pending, failed and untrusted candidate-only statuses', () => {
  for (const state of ['pending', 'failure']) {
    const x = candidateFixture();
    const status = x.statuses.statuses.find(s => s.context === 'ci/circleci: authichain-quality-gate');
    status.state = state;
    assert.throws(() => assertReleasePolicy({...x, candidate: true}), /authichain-quality-gate/);
  }
  const x = candidateFixture();
  x.statuses.statuses.find(s => s.context === 'ci/circleci: runtime-db-attestation-postgres').target_url =
    'https://circleci.com.evil.test/gh/undone0603/authichain-unified/2914';
  assert.throws(() => assertReleasePolicy({...x, candidate: true}), /runtime-db-attestation-postgres/);
});

test('live verifier applies candidate-only checks without changing the production default', async () => {
  const x = candidateFixture(), paths = [];
  const responses = {
    '/branches/main': x.branch,
    ['/rulesets/' + RULESET]: x.ruleset,
    ['/environments/' + ENV]: x.environment,
    ['/commits/' + SHA + '/status?per_page=100']: x.statuses,
  };
  const fakeFetch = async url => {
    const path = url.replace('https://api.github.com/repos/' + REPO, '');
    paths.push(path);
    return {ok: true, json: async () => responses[path]};
  };
  const result = await verifyLive({
    GH_TOKEN: 'test-token', REPOSITORY: REPO, TARGET_SHA: SHA, DISPATCH_SHA: SHA,
  }, fakeFetch, {candidate: true});
  assert.equal(result.checks, 8);
  assert.equal(paths.length, 4);
});

test('candidate requires exact main, the AuthiChain product gate, and database integration', () => {
  const x = fixture();
  x.candidate = true;
  x.statuses.statuses.pop();
  for (const name of ['authichain-quality-gate', 'runtime-db-attestation-postgres']) {
    x.statuses.statuses.push({context: 'ci/circleci: ' + name, state: 'success', target_url: CIRCLE_URL});
  }
  x.statuses.total_count = x.statuses.statuses.length;
  assert.equal(assertReleasePolicy(x).checks, 8);
  assert.throws(() => assertReleasePolicy({...x, candidate: false}), /main-quality-gate/);
  assert.throws(() => assertReleasePolicy({...x, shaMatchPath: 'ancestor'}), /candidate requires/);
  for (const status of x.statuses.statuses.slice(-2)) {
    status.state = 'pending';
    assert.throws(() => assertReleasePolicy(x), new RegExp(status.context));
    status.state = 'success';
  }
});

// ---- CircleCI mode (.circleci/deploy.yml) ----
import {assertCircleciReleasePolicy, classifyCircleciStatuses, verifyCircleciLive,
  CIRCLECI_DEPLOY_REQUIRED} from './autonomous-release-gate.mjs';
const WF = 'https://app.circleci.com/workflow/bcdfeea8-d5ad-4666-a473-52a6a061f960';
function circleFixture() {
  const base = fixture();
  return {
    repo: REPO, circleSha: SHA, circleBranch: 'main', pullRequest: '', tag: '',
    branch: base.branch, ruleset: {...base.ruleset, current_user_can_bypass: 'never'},
    statuses: {total_count: CIRCLECI_DEPLOY_REQUIRED.length,
      statuses: CIRCLECI_DEPLOY_REQUIRED.map(context => ({context, state: 'success', target_url: WF}))},
  };
}
function circleRejects(change, why) {const x = circleFixture(); change(x); assert.throws(() => assertCircleciReleasePolicy(x), why);}
const CIRCLE_ENV = {CIRCLE_PROJECT_USERNAME: 'undone0603', CIRCLE_PROJECT_REPONAME: 'authichain-unified',
  CIRCLE_BRANCH: 'main', CIRCLE_SHA1: SHA};

test('circleci mode: accepts exact protected main with all eight quality statuses and needs no environment', () => {
  assert.deepEqual(assertCircleciReleasePolicy(circleFixture()), {sha: SHA, checks: 8, mode: 'circleci'});
  assert.ok(CIRCLECI_DEPLOY_REQUIRED.includes('ci/circleci: runtime-db-attestation-postgres'));
  for (const name of REQUIRED) assert.ok(CIRCLECI_DEPLOY_REQUIRED.includes(name));
});
test('circleci mode does not weaken the GitHub mode: the environment check still applies there', () => {
  rejects(x => x.environment = null, /environment/);
});
test('circleci mode: rejects non-main, pull request, tag, malformed SHA and moved main', () => {
  circleRejects(x => x.repo = 'someone/else', /wrong repository/);
  circleRejects(x => x.circleBranch = 'ci/circleci-autonomous', /not on main/);
  circleRejects(x => x.pullRequest = 'https://github.com/undone0603/authichain-unified/pull/1', /pull request/);
  circleRejects(x => x.tag = 'v1', /tag/);
  circleRejects(x => x.circleSha = 'abc', /CIRCLE_SHA1/);
  circleRejects(x => x.branch.commit.sha = 'b'.repeat(40), /moved/);
  circleRejects(x => x.branch.protected = false, /not protected/);
});
test('circleci mode: keeps the active no-bypass main PR ruleset', () => {
  circleRejects(x => x.ruleset.enforcement = 'disabled', /ruleset/);
  circleRejects(x => x.ruleset.rules = [], /ruleset/);
  circleRejects(x => x.ruleset.bypass_actors = [{actor_id: 1}], /ruleset/);
  circleRejects(x => x.ruleset.current_user_can_bypass = 'always', /bypass/);
});
test('circleci mode: every required status must be the newest success with a pinned CircleCI link', () => {
  for (const name of CIRCLECI_DEPLOY_REQUIRED) {
    for (const change of [s => s.state = 'pending', s => s.state = 'failure', s => s.state = 'error',
      s => s.target_url = WF.replace('app.circleci.com/', 'app.circleci.com.evil.test/'),
      s => s.target_url = WF + '/extra', s => s.context = 'ci/unrelated']) {
      circleRejects(x => change(x.statuses.statuses.find(s => s.context === name)), new RegExp(name.replaceAll('-', '\\-')));
    }
  }
  circleRejects(x => {x.statuses.statuses.unshift({...x.statuses.statuses[0], state: 'failure'});
    x.statuses.total_count += 1;}, /test-workers/);
  circleRejects(x => {x.statuses.total_count = 101;}, /status evidence/);
  const jobLinks = circleFixture();
  jobLinks.statuses.statuses.forEach(s => {s.target_url = WF + '/job/87f65d57-d79f-4b16-bc74-bc212fb2c9ea';});
  assert.equal(assertCircleciReleasePolicy(jobLinks).checks, 8);
});
test('circleci mode: classify separates pending (wait) from failed (stop)', () => {
  const x = circleFixture();
  x.statuses.statuses[0].state = 'pending';
  x.statuses.statuses[1].state = 'failure';
  x.statuses.statuses.pop(); x.statuses.total_count -= 1;
  const r = classifyCircleciStatuses(x.statuses);
  assert.deepEqual(r.failed, [CIRCLECI_DEPLOY_REQUIRED[1]]);
  assert.deepEqual(r.pending, [CIRCLECI_DEPLOY_REQUIRED[0], CIRCLECI_DEPLOY_REQUIRED.at(-1)]);
});

function circleFetch(responsesByPath, paths, sequence = {}) {
  return async (url, init) => {
    assert.equal(init.headers.Authorization, undefined, 'CircleCI mode must not send a token');
    const path = url.replace('https://api.github.com/repos/' + REPO, '');
    paths.push(path);
    if (sequence[path]?.length) return sequence[path].shift();
    return {ok: true, json: async () => responsesByPath[path]};
  };
}
function circleResponses(x) {
  return {'/branches/main': x.branch, ['/rulesets/' + RULESET]: x.ruleset,
    ['/commits/' + SHA + '/status?per_page=100']: x.statuses};
}
test('circleci live: three unauthenticated read-only GitHub reads, no environment read', async () => {
  const x = circleFixture(), paths = [];
  const result = await verifyCircleciLive(CIRCLE_ENV, circleFetch(circleResponses(x), paths));
  assert.equal(result.checks, 8);
  assert.deepEqual(paths.sort(), Object.keys(circleResponses(x)).sort());
});
test('circleci live: rejects bad identity before any network read', async () => {
  for (const env of [{...CIRCLE_ENV, CIRCLE_BRANCH: 'feature'}, {...CIRCLE_ENV, CIRCLE_PULL_REQUEST: 'x'},
    {...CIRCLE_ENV, CIRCLE_PR_NUMBER: '7'}, {...CIRCLE_ENV, CIRCLE_TAG: 'v1'},
    {...CIRCLE_ENV, CIRCLE_PROJECT_USERNAME: 'fork'}, {...CIRCLE_ENV, CIRCLE_SHA1: ''}]) {
    const paths = [];
    await assert.rejects(verifyCircleciLive(env, circleFetch({}, paths)), /release policy/);
    assert.equal(paths.length, 0);
  }
});
test('circleci live wait: polls pending statuses, retries rate limits, then verifies', async () => {
  const x = circleFixture(), paths = [], slept = [];
  const pending = structuredClone(x.statuses); pending.statuses[0].state = 'pending';
  const statusPath = '/commits/' + SHA + '/status?per_page=100';
  const sequence = {[statusPath]: [
    {ok: true, json: async () => pending},
    {ok: false, status: 403},
  ]};
  let t = 0;
  const result = await verifyCircleciLive(CIRCLE_ENV, circleFetch(circleResponses(x), paths, sequence), {
    wait: true, timeoutMs: 10_000, intervalMs: 1000, sleep: async ms => {slept.push(ms); t += ms;}, now: () => t,
  });
  assert.equal(result.checks, 8);
  assert.deepEqual(slept, [1000, 1000]);
});
test('circleci live wait: stops at once on a failed status and on moved main; times out when pending', async () => {
  const statusPath = '/commits/' + SHA + '/status?per_page=100';
  const failed = circleFixture(); failed.statuses.statuses[2].state = 'failure';
  await assert.rejects(verifyCircleciLive(CIRCLE_ENV, circleFetch(circleResponses(failed), []), {
    wait: true, sleep: async () => assert.fail('must not wait after a failure')}), /typecheck-ratchet/);
  const moved = circleFixture(); moved.branch.commit.sha = 'b'.repeat(40);
  await assert.rejects(verifyCircleciLive(CIRCLE_ENV, circleFetch(circleResponses(moved), []), {wait: true}), /moved/);
  const stuck = circleFixture(); stuck.statuses.statuses[0].state = 'pending';
  let t = 0; const paths = [];
  await assert.rejects(verifyCircleciLive(CIRCLE_ENV, circleFetch(circleResponses(stuck), paths), {
    wait: true, timeoutMs: 5000, intervalMs: 1000, sleep: async ms => {t += ms;}, now: () => t}), /timed out/);
  assert.ok(paths.filter(p => p === statusPath).length <= 6, 'polling stays bounded');
  await assert.rejects(verifyCircleciLive(CIRCLE_ENV, circleFetch({}, []), {timeoutMs: 1e9}), /wait bounds/);
});
test('circleci live: a non-transient GitHub read failure rejects the release', async () => {
  await assert.rejects(verifyCircleciLive(CIRCLE_ENV, async () => ({ok: false, status: 404})), /HTTP 404/);
});
