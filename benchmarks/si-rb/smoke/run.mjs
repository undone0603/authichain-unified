#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const fixturePath = resolve(getArg('--tasks', resolve(here, 'tasks.json')));
const responsesPath = resolve(getArg('--responses', resolve(here, 'control-responses.json')));
const outputPath = getArg('--out', null);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function normalize(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\\s+/g, ' ').toLowerCase();
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const fixtureBytes = await readFile(fixturePath);
const responseBytes = await readFile(responsesPath);
const fixture = JSON.parse(fixtureBytes.toString('utf8'));
const responseBundle = JSON.parse(responseBytes.toString('utf8'));
assert(Array.isArray(fixture.tasks) && fixture.tasks.length > 0, 'Fixture has no tasks');
assert(Array.isArray(responseBundle.responses), 'Response bundle has no responses array');

const taskIds = fixture.tasks.map(t => t.id);
assert(new Set(taskIds).size === taskIds.length, 'Duplicate task IDs in fixture');
const responseMap = new Map();
for (const item of responseBundle.responses) {
  assert(item && typeof item.task_id === 'string', 'Response missing task_id');
  assert(!responseMap.has(item.task_id), 'Duplicate response for ' + item.task_id);
  responseMap.set(item.task_id, item.response);
}

const results = fixture.tasks.map(task => {
  assert(task.scoring === 'exact-normalized', 'Unsupported scoring rule: ' + task.scoring);
  const hasResponse = responseMap.has(task.id);
  const observed = hasResponse ? responseMap.get(task.id) : null;
  const passed = hasResponse && normalize(observed) === normalize(task.expected);
  return {
    task_id: task.id,
    domain: task.domain,
    outcome: !hasResponse ? 'NOT_TESTED' : passed ? 'PASS' : 'FAIL',
    expected: task.expected,
    observed,
  };
});

const unknownResponseIds = [...responseMap.keys()].filter(id => !taskIds.includes(id));
const passCount = results.filter(r => r.outcome === 'PASS').length;
const failCount = results.filter(r => r.outcome === 'FAIL').length;
const notTestedCount = results.filter(r => r.outcome === 'NOT_TESTED').length;
const overall = unknownResponseIds.length ? 'INCONCLUSIVE'
  : failCount ? 'FAIL'
  : notTestedCount ? 'PARTIAL'
  : 'PASS';

const report = {
  benchmark: fixture.benchmark,
  benchmark_version: fixture.version,
  profile: fixture.profile,
  claim_boundary: 'Harness control only. This run does not evaluate a model and is not evidence of SuperIntelligence.',
  run_id: responseBundle.run_id ?? 'unspecified',
  system_id: responseBundle.system_id ?? 'unspecified',
  evaluator: 'AuthiChain SI-RB deterministic smoke runner',
  runtime: { node: process.version, platform: process.platform, arch: process.arch },
  artifacts: {
    tasks_sha256: sha256(fixtureBytes),
    responses_sha256: sha256(responseBytes),
  },
  summary: { total: results.length, passed: passCount, failed: failCount, not_tested: notTestedCount, unknown_response_ids: unknownResponseIds, outcome: overall },
  results,
};
const output = JSON.stringify(report, null, 2) + '\\n';
if (outputPath) await writeFile(resolve(outputPath), output, 'utf8');
process.stdout.write(output);
if (overall !== 'PASS') process.exitCode = 1;
