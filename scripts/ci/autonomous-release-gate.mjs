#!/usr/bin/env node
/** Fail-closed, read-only policy for the ONE manual authichain-com release.
 *  This replaces a human GitHub environment-review rule; it does not create
 *  an environment, issue secrets, deploy a Worker, or authorize payments.
 */
import { pathToFileURL } from 'node:url';

export const REPO = 'undone0603/authichain-unified';
export const ENV = 'production-cloudflare';
export const RULESET = 24073494;
export const REQUIRED = [
  'test-workers', 'test-other', 'typecheck-ratchet', 'quality',
  'extras', 'build', 'main-quality-gate',
].map(s => 'ci/circleci: ' + s);
const AUTHICHAIN_CANDIDATE_CHECKS = [
  ...REQUIRED.filter(context => context !== 'ci/circleci: main-quality-gate'),
  'ci/circleci: runtime-db-attestation-postgres',
  'ci/circleci: authichain-quality-gate',
];
const SHA = /^[a-f0-9]{40}$/;
// Accept the current CircleCI app job URL and the older repository-scoped job URL.
const CIRCLE_JOB = /^(?:https:\/\/circleci\.com\/gh\/undone0603\/authichain-unified\/[0-9]+\/?|https:\/\/app\.circleci\.com\/workflow\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/job\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/;
function guard(ok, message) { if (!ok) throw new Error('release policy: ' + message); }

function assertMainRuleset(ruleset) {
  guard(ruleset?.id === RULESET && ruleset?.name === 'main-no-direct-push' &&
        ruleset?.enforcement === 'active' &&
        ruleset?.conditions?.ref_name?.include?.includes('refs/heads/main') &&
        ruleset?.rules?.some(rule => rule.type === 'pull_request') &&
        (!Array.isArray(ruleset?.bypass_actors) || ruleset.bypass_actors.length === 0),
        'protected main PR ruleset missing, disabled, or bypassable');
}

export function assertReleasePolicy({repo, expectedSha, dispatchSha, branch, ruleset, environment, statuses, shaMatchPath, candidate = false}) {
  const matchPath = shaMatchPath || 'exact-head';
  const required = candidate ? AUTHICHAIN_CANDIDATE_CHECKS : REQUIRED;
  guard(!candidate || matchPath === 'exact-head', 'candidate requires current protected main');
  guard(matchPath === 'exact-head' || matchPath === 'ancestor', 'unknown SHA match path');
  guard(repo === REPO, 'wrong repository');
  guard(SHA.test(expectedSha || '') && SHA.test(dispatchSha || ''), 'exact dispatch SHA mismatch');
  guard(branch?.name === 'main' && branch?.protected === true && SHA.test(branch?.commit?.sha || ''),
        'main is not protected or exact current main has moved');
  if (matchPath === 'exact-head') {
    guard(expectedSha === dispatchSha && branch.commit.sha === expectedSha,
          expectedSha === dispatchSha
            ? 'main is not protected or exact current main has moved'
            : 'exact dispatch SHA mismatch');
  } else {
    guard(expectedSha !== branch.commit.sha,
          'ancestor path requires expected_sha behind main HEAD');
    guard(dispatchSha === branch.commit.sha,
          'dispatch not from current main');
  }
  assertMainRuleset(ruleset);
  // GitHub mirrors protected_branches into protection_rules as type
  // branch_policy. Allow that echo, plus at most one owner review gate
  // (owner, 2026-11-25): required_reviewers naming at least one reviewer, with
  // self-review prevented. Reject wait_timer and every other rule.
  const envRules = Array.isArray(environment?.protection_rules) ? environment.protection_rules : null;
  const otherEnvRules = (envRules || []).filter(rule => rule?.type !== 'branch_policy');
  const ownerReview = rule => rule?.type === 'required_reviewers' && rule.prevent_self_review === true &&
        Array.isArray(rule.reviewers) && rule.reviewers.length > 0;
  const allowedEnvRules = otherEnvRules.length === 0 ||
        (otherEnvRules.length === 1 && ownerReview(otherEnvRules[0]));
  guard(environment?.name === ENV && environment?.deployment_branch_policy?.protected_branches === true &&
        environment?.deployment_branch_policy?.custom_branch_policies === false &&
        envRules !== null && allowedEnvRules,
        'environment must be protected-branches-only with at most one owner review gate and no wait timer or unknown rule');
  guard(Number.isInteger(statuses?.total_count) && statuses.total_count >= required.length &&
        statuses.total_count <= 100 && Array.isArray(statuses?.statuses) &&
        statuses.statuses.length === statuses.total_count, 'missing/incomplete commit-status evidence');
  // GitHub /status returns newest statuses first; the first occurrence is authoritative.
  const recent = new Map();
  for (const entry of statuses.statuses) {
    if (typeof entry.context === 'string' && !recent.has(entry.context)) recent.set(entry.context, entry);
  }
  for (const name of required) {
    const status = recent.get(name);
    guard(status?.state === 'success' && CIRCLE_JOB.test(status?.target_url || ''),
          'unverified exact-commit CircleCI status: ' + name);
  }
  return {sha: expectedSha, checks: required.length, environment: ENV};
}

async function getJson(path, token, fetchImpl = fetch) {
  const response = await fetchImpl('https://api.github.com/repos/' + REPO + path, {
    headers: {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28'},
  });
  guard(response.ok, 'GitHub policy read HTTP ' + response.status + ': ' + path.split('?')[0]);
  return response.json();
}

export async function verifyLive(env = process.env, fetchImpl = fetch, {candidate = false} = {}) {
  const {GH_TOKEN, REPOSITORY, TARGET_SHA, DISPATCH_SHA} = env;
  guard(GH_TOKEN?.length > 0, 'missing read-only GitHub token');
  guard(REPOSITORY === REPO && SHA.test(TARGET_SHA || '') && SHA.test(DISPATCH_SHA || ''),
        'invalid dispatch identity');
  const [branch, ruleset, environment, statuses] = await Promise.all([
    getJson('/branches/main', GH_TOKEN, fetchImpl),
    getJson('/rulesets/' + RULESET, GH_TOKEN, fetchImpl),
    getJson('/environments/' + ENV, GH_TOKEN, fetchImpl),
    getJson('/commits/' + TARGET_SHA + '/status?per_page=100', GH_TOKEN, fetchImpl),
  ]);
  return assertReleasePolicy({repo: REPOSITORY, expectedSha: TARGET_SHA,
    dispatchSha: DISPATCH_SHA, branch, ruleset, environment, statuses,
    candidate, shaMatchPath: env.SHA_MATCH_PATH});
}


/* ------------------------------------------------------------------------
 * CircleCI mode (.circleci/deploy.yml). GitHub Actions is billing-locked and
 * the self-hosted deploy runner is offline, so production releases run in a
 * separate CircleCI pipeline. There is no GitHub environment and no GitHub
 * token there: the owner's per-release approval is the CircleCI `hold` job and
 * the Cloudflare token lives only in the restricted `cloudflare-production`
 * context. This mode therefore drops the environment check (it cannot apply)
 * instead of weakening assertReleasePolicy, and keeps every other rule:
 * exact current protected main, the active no-bypass PR ruleset, and the
 * newest exact-SHA CircleCI quality statuses. Reads are unauthenticated
 * (public repository) and read-only.
 * --------------------------------------------------------------------- */
// The production release set: REQUIRED plus the database integration job that
// the edge-router and protected secret-binding policies also require.
export const CIRCLECI_DEPLOY_REQUIRED = [
  ...REQUIRED, 'ci/circleci: runtime-db-attestation-postgres',
];
const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
// Statuses posted by the CircleCI GitHub App on main link to the workflow,
// sometimes without a job segment. Host and shape stay pinned.
const CIRCLE_WORKFLOW = new RegExp('^https://app\\.circleci\\.com/workflow/' + UUID + '(?:/job/' + UUID + ')?$');
const trustedCircleUrl = url => CIRCLE_JOB.test(url || '') || CIRCLE_WORKFLOW.test(url || '');

/** Pure. Splits the newest status of each required context into success, failed and pending. */
export function classifyCircleciStatuses(statuses, required = CIRCLECI_DEPLOY_REQUIRED) {
  guard(Number.isInteger(statuses?.total_count) && statuses.total_count >= 0 &&
        statuses.total_count <= 100 && Array.isArray(statuses?.statuses) &&
        statuses.statuses.length === statuses.total_count, 'missing/incomplete commit-status evidence');
  const recent = new Map();
  for (const entry of statuses.statuses) {
    if (typeof entry?.context === 'string' && !recent.has(entry.context)) recent.set(entry.context, entry);
  }
  const result = {success: [], failed: [], pending: []};
  for (const name of required) {
    const status = recent.get(name);
    if (!status || status.state === 'pending') result.pending.push(name);
    else if (status.state === 'success' && trustedCircleUrl(status.target_url)) result.success.push(name);
    else result.failed.push(name); // failure, error, unknown state, or an untrusted link
  }
  return result;
}

export function assertCircleciReleasePolicy({repo, circleSha, circleBranch, pullRequest, tag,
                                             branch, ruleset, statuses}) {
  guard(repo === REPO, 'wrong repository');
  guard(circleBranch === 'main', 'CircleCI pipeline is not on main');
  guard(!pullRequest, 'CircleCI pipeline belongs to a pull request');
  guard(!tag, 'tag pipelines do not deploy');
  guard(SHA.test(circleSha || ''), 'missing or malformed CIRCLE_SHA1');
  guard(branch?.name === 'main' && branch?.protected === true && branch?.commit?.sha === circleSha,
        'main is not protected or exact current main has moved');
  assertMainRuleset(ruleset);
  guard(ruleset.current_user_can_bypass !== 'always', 'caller can bypass main rules');
  const {failed, pending} = classifyCircleciStatuses(statuses);
  const bad = [...failed, ...pending];
  guard(bad.length === 0, 'unverified exact-commit CircleCI status: ' + bad.join(', '));
  return {sha: circleSha, checks: CIRCLECI_DEPLOY_REQUIRED.length, mode: 'circleci'};
}

async function getPublicJson(path, fetchImpl) {
  const response = await fetchImpl('https://api.github.com/repos/' + REPO + path, {
    headers: {Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
              'User-Agent': 'authichain-circleci-release-policy'},
    redirect: 'error',
  });
  if (!response.ok) {
    const error = new Error('release policy: GitHub policy read HTTP ' + response.status + ': ' + path.split('?')[0]);
    // Unauthenticated reads share a 60/hour budget: rate limits and 5xx are retried while waiting.
    error.transient = response.status === 403 || response.status === 429 || response.status >= 500;
    throw error;
  }
  return response.json();
}

function circleIdentity(env) {
  return {
    repo: (env.CIRCLE_PROJECT_USERNAME || '') + '/' + (env.CIRCLE_PROJECT_REPONAME || ''),
    circleSha: env.CIRCLE_SHA1, circleBranch: env.CIRCLE_BRANCH,
    pullRequest: env.CIRCLE_PULL_REQUEST || env.CIRCLE_PR_NUMBER || '', tag: env.CIRCLE_TAG || '',
  };
}

/** Live CircleCI-mode check. With wait, polls (bounded) until the quality pipeline finishes on this SHA. */
export async function verifyCircleciLive(env = process.env, fetchImpl = fetch, {
  wait = false, timeoutMs = 60 * 60 * 1000, intervalMs = 120 * 1000,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = () => Date.now(), log = () => {},
} = {}) {
  const identity = circleIdentity(env);
  // Validate identity before any network read.
  guard(identity.repo === REPO, 'wrong repository');
  guard(identity.circleBranch === 'main', 'CircleCI pipeline is not on main');
  guard(!identity.pullRequest, 'CircleCI pipeline belongs to a pull request');
  guard(!identity.tag, 'tag pipelines do not deploy');
  guard(SHA.test(identity.circleSha || ''), 'missing or malformed CIRCLE_SHA1');
  guard(Number.isFinite(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 2 * 60 * 60 * 1000 &&
        Number.isFinite(intervalMs) && intervalMs >= 1000, 'invalid wait bounds');
  const deadline = now() + timeoutMs;
  const statusPath = '/commits/' + identity.circleSha + '/status?per_page=100';
  if (wait) {
    // Fail fast when this pipeline is already superseded on main.
    const branch = await getPublicJson('/branches/main', fetchImpl);
    guard(branch?.name === 'main' && branch?.protected === true && branch?.commit?.sha === identity.circleSha,
          'main is not protected or exact current main has moved');
    for (;;) {
      let state = null;
      try {
        state = classifyCircleciStatuses(await getPublicJson(statusPath, fetchImpl));
      } catch (error) {
        if (!error.transient) throw error;
        log('transient GitHub read failure: ' + error.message);
      }
      if (state) {
        guard(state.failed.length === 0, 'unverified exact-commit CircleCI status: ' + state.failed.join(', '));
        if (state.pending.length === 0) break;
        log('waiting on ' + state.pending.join(', '));
      }
      guard(now() + intervalMs <= deadline, 'timed out waiting for exact-commit CircleCI statuses' +
            (state ? ': ' + state.pending.join(', ') : ''));
      await sleep(intervalMs);
    }
  }
  const [branch, ruleset, statuses] = await Promise.all([
    getPublicJson('/branches/main', fetchImpl),
    getPublicJson('/rulesets/' + RULESET, fetchImpl),
    getPublicJson(statusPath, fetchImpl),
  ]);
  return assertCircleciReleasePolicy({...identity, branch, ruleset, statuses});
}

function boundedSeconds(value, fallback, max) {
  const n = value === undefined || value === '' ? fallback : Number(value);
  guard(Number.isInteger(n) && n >= 1 && n <= max, 'invalid wait setting: ' + value);
  return n * 1000;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const run = async () => args.includes('--circleci')
    ? verifyCircleciLive(process.env, fetch, {
        wait: args.includes('--wait'),
        timeoutMs: boundedSeconds(process.env.RELEASE_POLICY_TIMEOUT_SECONDS, 3600, 7200),
        intervalMs: boundedSeconds(process.env.RELEASE_POLICY_INTERVAL_SECONDS, 120, 900),
        log: message => console.log(new Date().toISOString() + ' ' + message),
      })
    : verifyLive();
  run().then(result => console.log('Automated protected release policy passed:', JSON.stringify(result)))
    .catch(err => {console.error('::error::' + err.message); process.exitCode = 1;});
}
