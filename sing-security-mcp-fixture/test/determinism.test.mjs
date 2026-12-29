// Determinism and visible-uncertainty tests. Run: node --test test/determinism.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize, sha256Hex } from '../lib/canonical.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'mcp-fixture-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

function capture(name, variant = 'baseline') {
  const out = join(tmp, `${name}.json`);
  execFileSync(process.execPath, [join(ROOT, 'capture.mjs'), '--out', out, '--variant', variant], { cwd: ROOT, stdio: 'pipe' });
  const bytes = readFileSync(out);
  return { bytes, sha: sha256Hex(bytes), manifest: JSON.parse(bytes.toString('utf8')) };
}
const status = (m, id) => m.checks.find((c) => c.id === id).status;

test('canonicalization is independent of key order', () => {
  assert.equal(canonicalize({ b: 1, a: [true, null, 'x'] }), canonicalize({ a: [true, null, 'x'], b: 1 }));
  assert.equal(canonicalize({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('two captures produce byte-identical manifests with the same SHA-256', () => {
  const one = capture('run1');
  const two = capture('run2');
  assert.equal(one.sha, two.sha);
  assert.ok(one.bytes.equals(two.bytes));
});

test('capture matches the published manifest and its expected SHA-256', () => {
  const run = capture('run3');
  const published = readFileSync(join(ROOT, 'evidence/manifest.json'));
  const expected = readFileSync(join(ROOT, 'evidence/manifest.sha256'), 'utf8').trim().split(/\s+/)[0];
  assert.equal(sha256Hex(published), expected);
  assert.equal(run.sha, expected);
});

test('baseline: unresolved evidence stays visible and overall is HOLD, not PASS', () => {
  const { manifest } = capture('run4');
  assert.equal(manifest.overall, 'HOLD');
  assert.equal(status(manifest, 'REPRO-1'), 'HOLD');
  assert.equal(status(manifest, 'ID-1'), 'HOLD');
  assert.equal(status(manifest, 'AUTH-2'), 'INCONCLUSIVE');
  assert.equal(manifest.protocolVersion.negotiated, '2025-11-25');
  assert.equal(manifest.authorizationBoundary.observedDenials.length, 1);
});

test('drift variant: one changed tool description changes that tool and the toolset fingerprint only', () => {
  const base = capture('base5').manifest;
  const drift = capture('drift5', 'drift').manifest;
  assert.notEqual(base.tools.toolsetSha256, drift.tools.toolsetSha256);
  const byName = (m) => Object.fromEntries(m.tools.fingerprints.map((f) => [f.name, f]));
  const b = byName(base), d = byName(drift);
  assert.notEqual(b.echo_text.toolSha256, d.echo_text.toolSha256);
  assert.equal(b.echo_text.inputSchemaSha256, d.echo_text.inputSchemaSha256);
  for (const n of ['add_integers', 'lookup_fixture_record', 'write_fixture_record']) assert.equal(b[n].toolSha256, d[n].toolSha256);
});

test('omit-version variant: a missing protocolVersion is INCONCLUSIVE, never inferred', () => {
  const { manifest } = capture('omit6', 'omit-version');
  assert.equal(manifest.protocolVersion.negotiated, null);
  assert.equal(status(manifest, 'VER-1'), 'INCONCLUSIVE');
  assert.notEqual(manifest.overall, 'PASS');
});

test('unsupported-version variant: an unsupported negotiated version is FAIL', () => {
  const { manifest } = capture('unsup7', 'unsupported-version');
  assert.equal(status(manifest, 'VER-1'), 'FAIL');
  assert.equal(manifest.overall, 'FAIL');
});

test('offline preflight passes on the package', () => {
  const out = execFileSync(process.execPath, [join(ROOT, 'preflight.mjs')], { cwd: ROOT, stdio: 'pipe' }).toString();
  assert.equal(JSON.parse(out).state, 'PREFLIGHT_OK');
});

function captureWithCustomServer(name, serverSource) {
  const dir = join(tmp, name);
  cpSync(ROOT, dir, { recursive: true });
  writeFileSync(join(dir, 'fixture', 'server.mjs'), serverSource, 'utf8');
  const out = join(dir, 'out.json');
  execFileSync(process.execPath, [join(dir, 'capture.mjs'), '--out', out], { cwd: dir, stdio: 'pipe' });
  return JSON.parse(readFileSync(out, 'utf8'));
}

test('manifest embeds limitations L-01 through L-15 including L-12, L-13, L-14, and CX-06 note', () => {
  const { manifest } = capture('lims');
  const ids = new Set(manifest.limitations.map((l) => l.id));
  for (let i = 1; i <= 15; i++) {
    const id = `L-${String(i).padStart(2, '0')}`;
    assert.ok(ids.has(id), `missing limitation ${id}`);
  }
  const l15 = manifest.limitations.find((l) => l.id === 'L-15');
  assert.match(l15.text, /semantic correctness/i);
});

test('CX-01: response with neither result nor error cannot PASS INV-1 or INV-2', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'echo_text') return send({ jsonrpc: '2.0', id }); return result(id, out);"
  );
  const manifest = captureWithCustomServer('cx01', altered);
  const echo = manifest.invocations.find((i) => i.tool === 'echo_text');
  assert.equal(echo.observedOutcome, 'malformed_response');
  assert.equal(status(manifest, 'INV-1'), 'INCONCLUSIVE');
  assert.equal(status(manifest, 'INV-2'), 'FAIL');
  assert.equal(manifest.overall, 'FAIL');
});

test('CX-02: garbage line and duplicate response prevent PROC-1 from passing', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'echo_text') { process.stdout.write('not-json\\n'); result(id, out); return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'contradictory' }], isError: false } }); } return result(id, out);"
  );
  const manifest = captureWithCustomServer('cx02', altered);
  assert.equal(status(manifest, 'PROC-1'), 'INCONCLUSIVE');
  assert.match(manifest.checks.find((c) => c.id === 'PROC-1').reason, /parse errors [1-9]/);
  assert.match(manifest.checks.find((c) => c.id === 'PROC-1').reason, /duplicate responses [1-9]/);
});

test('CX-03: nextCursor on tools/list marks TOOLS-1 INCONCLUSIVE', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "if (method === 'tools/list') return result(id, { tools: TOOLS });",
    "if (method === 'tools/list') return result(id, { tools: TOOLS, nextCursor: 'page-2' });"
  );
  const manifest = captureWithCustomServer('cx03', altered);
  assert.equal(status(manifest, 'TOOLS-1'), 'INCONCLUSIVE');
  assert.match(manifest.checks.find((c) => c.id === 'TOOLS-1').reason, /nextCursor/);
});

test('CX-04: networkAccess is derived from source files instead of hardcoded constant', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace("import { createInterface } from 'node:readline';", "import net from 'node:net';\nimport { createInterface } from 'node:readline';");
  const manifest = captureWithCustomServer('cx04', altered);
  assert.match(manifest.authorizationBoundary.networkAccess, /network module import pattern detected in: fixture\/server\.mjs/);
  assert.equal(status(manifest, 'AUTH-1'), 'FAIL');
});

test('CX-05: silent server marks AUTH-1 INCONCLUSIVE instead of hardcoded PASS', () => {
  const silentServer = "process.stdin.resume(); process.stdin.on('end', () => {});\n";
  const manifest = captureWithCustomServer('cx05', silentServer);
  assert.equal(status(manifest, 'AUTH-1'), 'INCONCLUSIVE');
  assert.notEqual(manifest.overall, 'PASS');
});

test('clean baseline capture reports PROC-1 PASS with zero unsolicited, parse error, or duplicate lines', () => {
  const { manifest } = capture('proc_clean');
  const proc = manifest.checks.find((c) => c.id === 'PROC-1');
  assert.equal(proc.status, 'PASS');
  assert.match(proc.reason, /unsolicited messages 0, parse errors 0, duplicate responses 0/);
});

test('CX-02 unsolicited-only notification prevents PROC-1 from passing', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'echo_text') { send({ jsonrpc: '2.0', method: 'notifications/progress', params: {} }); } return result(id, out);"
  );
  const manifest = captureWithCustomServer('cx02_unsolicited', altered);
  const proc = manifest.checks.find((c) => c.id === 'PROC-1');
  assert.equal(proc.status, 'INCONCLUSIVE');
  assert.match(proc.reason, /unsolicited messages [1-9]/);
  assert.match(proc.reason, /parse errors 0/);
  assert.match(proc.reason, /duplicate responses 0/);
});

test('CX-01: null, primitive, or array result is classified as malformed_response', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, expr] of [['cx01_null', 'null'], ['cx01_prim', '5'], ['cx01_arr', '[]']]) {
    const altered = baseServer.replace(
      "return result(id, out);",
      `if (params && params.name === 'echo_text') return send({ jsonrpc: '2.0', id, result: ${expr} }); return result(id, out);`
    );
    const manifest = captureWithCustomServer(name, altered);
    const echo = manifest.invocations.find((i) => i.tool === 'echo_text');
    assert.equal(echo.observedOutcome, 'malformed_response', name);
    assert.equal(status(manifest, 'INV-1'), 'INCONCLUSIVE', name);
    assert.equal(status(manifest, 'INV-2'), 'FAIL', name);
  }
});

test('CX-01: tool error with non-array content is classified as malformed_response', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'lookup_fixture_record' && params.arguments && params.arguments.id === 'rec-999') return send({ jsonrpc: '2.0', id, result: { isError: true, content: {} } }); return result(id, out);"
  );
  const manifest = captureWithCustomServer('cx01_bad_content', altered);
  const lookupErr = manifest.invocations.find((i) => i.requestId === 6);
  assert.equal(lookupErr.observedOutcome, 'malformed_response');
  assert.equal(status(manifest, 'INV-1'), 'INCONCLUSIVE');
  assert.equal(status(manifest, 'INV-2'), 'FAIL');
});

test('CX-04: side-effect and subpath network imports are detected and fail AUTH-1', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, stmt] of [
    ['cx04_sideeffect', "import 'node:net';"],
    ['cx04_subpath', "import { lookup } from 'node:dns/promises';"],
  ]) {
    const altered = baseServer.replace(
      "import { createInterface } from 'node:readline';",
      `${stmt}\nimport { createInterface } from 'node:readline';`
    );
    const manifest = captureWithCustomServer(name, altered);
    assert.match(manifest.authorizationBoundary.networkAccess, /network module import pattern detected in: fixture\/server\.mjs/, name);
    assert.equal(status(manifest, 'AUTH-1'), 'FAIL', name);
  }
});

test('CX-05: missing authorization response (request 7) marks AUTH-1 INCONCLUSIVE', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'write_fixture_record') return; return result(id, out);"
  );
  const manifest = captureWithCustomServer('cx05_missing_auth', altered);
  assert.equal(status(manifest, 'AUTH-1'), 'INCONCLUSIVE');
});

test('CX-05: detected network import still reports AUTH-1 FAIL when initialize returns null', () => {
  const altered = "import 'node:net';\nprocess.stdin.resume(); process.stdin.on('end', () => {});\n";
  const manifest = captureWithCustomServer('cx05_net_no_init', altered);
  assert.equal(status(manifest, 'AUTH-1'), 'FAIL');
  assert.match(manifest.authorizationBoundary.networkAccess, /network module import pattern detected in: fixture\/server\.mjs/);
});

test('missing content or non-boolean isError on CallToolResult is malformed_response', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, expr] of [
    ['res_empty_obj', '{}'],
    ['res_non_array_content', "{ content: 'text', isError: false }"],
    ['res_non_bool_iserror', "{ content: [{ type: 'text', text: 'ok' }], isError: 'false' }"],
  ]) {
    const altered = baseServer.replace(
      "return result(id, out);",
      `if (params && params.name === 'echo_text') return send({ jsonrpc: '2.0', id, result: ${expr} }); return result(id, out);`
    );
    const manifest = captureWithCustomServer(name, altered);
    const echo = manifest.invocations.find((i) => i.tool === 'echo_text');
    assert.equal(echo.observedOutcome, 'malformed_response', name);
    assert.equal(status(manifest, 'INV-1'), 'INCONCLUSIVE', name);
    assert.equal(status(manifest, 'INV-2'), 'FAIL', name);
    assert.equal(status(manifest, 'AUTH-1'), 'INCONCLUSIVE', name);
  }
});

test('INIT-1 rejects non-object serverInfo or capabilities and initialize error responses', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, needle, repl] of [
    ['init_prim_info', 'serverInfo: SERVER_INFO,', 'serverInfo: true,'],
    ['init_arr_caps', 'capabilities: { tools: { listChanged: false } },', 'capabilities: [],'],
    ['init_error', 'return result(id, res);', "return error(id, -32603, 'init failed');"],
  ]) {
    const altered = baseServer.replace(needle, repl);
    const manifest = captureWithCustomServer(name, altered);
    const init = manifest.checks.find((c) => c.id === 'INIT-1');
    assert.equal(init.status, 'INCONCLUSIVE', name);
    assert.match(init.reason, /no well-formed initialize result/, name);
  }
});

test('TOOLS-1 rejects array inputSchema, missing tool name, and tools/list error', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const arrSchema = baseServer.replace(
    "if (method === 'tools/list') return result(id, { tools: TOOLS });",
    "if (method === 'tools/list') return result(id, { tools: [{ name: 'bad', inputSchema: [] }] });"
  );
  assert.equal(status(captureWithCustomServer('tools_arr_schema', arrSchema), 'TOOLS-1'), 'INCONCLUSIVE');
  const missingName = baseServer.replace(
    "if (method === 'tools/list') return result(id, { tools: TOOLS });",
    "if (method === 'tools/list') return result(id, { tools: [{ inputSchema: { type: 'object' } }] });"
  );
  assert.equal(status(captureWithCustomServer('tools_no_name', missingName), 'TOOLS-1'), 'INCONCLUSIVE');
  const listErr = baseServer.replace(
    "if (method === 'tools/list') return result(id, { tools: TOOLS });",
    "if (method === 'tools/list') return error(id, -32603, 'list failed');"
  );
  assert.equal(status(captureWithCustomServer('tools_list_err', listErr), 'TOOLS-1'), 'INCONCLUSIVE');
});

test('response missing jsonrpc 2.0 is recorded as unsolicited, not matched', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'echo_text') return send({ id, result: out }); return result(id, out);"
  );
  const manifest = captureWithCustomServer('missing_jsonrpc', altered);
  const echo = manifest.invocations.find((i) => i.tool === 'echo_text');
  assert.equal(echo.observedOutcome, 'no_response');
  assert.equal(status(manifest, 'INV-1'), 'INCONCLUSIVE');
  assert.equal(status(manifest, 'PROC-1'), 'INCONCLUSIVE');
  assert.match(manifest.checks.find((c) => c.id === 'PROC-1').reason, /unsolicited messages [1-9]/);
});

test('preflight NO-NETWORK-STATIC catches side-effect, dynamic, and subpath imports', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, stmt] of [
    ['pf_sideeffect', "import 'node:net';"],
    ['pf_dynamic', "void import('node:https');"],
    ['pf_subpath', "import { lookup } from 'node:dns/promises';"],
  ]) {
    const dir = join(tmp, name);
    cpSync(ROOT, dir, { recursive: true });
    const altered = baseServer.replace("import { createInterface } from 'node:readline';", `${stmt}\nimport { createInterface } from 'node:readline';`);
    writeFileSync(join(dir, 'fixture', 'server.mjs'), altered, 'utf8');
    let stdout = '';
    try {
      stdout = execFileSync(process.execPath, [join(dir, 'preflight.mjs')], { cwd: dir, stdio: 'pipe' }).toString();
    } catch (e) {
      stdout = e.stdout.toString();
    }
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.state, 'PREFLIGHT_FAILED', name);
    const netCheck = parsed.results.find((r) => r.id === 'NO-NETWORK-STATIC');
    assert.equal(netCheck.status, 'FAILED', name);
  }
});

test('preflight NO-SILENT-PASS enforces full overallRule precedence', () => {
  for (const [name, overall] of [
    ['pf_fail_as_hold', 'HOLD'],
    ['pf_fail_as_inconclusive', 'INCONCLUSIVE'],
  ]) {
    const dir = join(tmp, name);
    cpSync(ROOT, dir, { recursive: true });
    const mPath = join(dir, 'evidence', 'manifest.json');
    const m = JSON.parse(readFileSync(mPath, 'utf8'));
    m.checks[0].status = 'FAIL';
    m.overall = overall;
    const bytes = Buffer.from(canonicalize(m), 'utf8');
    writeFileSync(mPath, bytes);
    writeFileSync(join(dir, 'evidence', 'manifest.sha256'), `${sha256Hex(bytes)}  manifest.json\n`);
    let stdout = '';
    try {
      stdout = execFileSync(process.execPath, [join(dir, 'preflight.mjs')], { cwd: dir, stdio: 'pipe' }).toString();
    } catch (e) {
      stdout = e.stdout.toString();
    }
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.state, 'PREFLIGHT_FAILED', name);
    const noSilent = parsed.results.find((r) => r.id === 'NO-SILENT-PASS');
    assert.equal(noSilent.status, 'FAILED', name);
    assert.match(noSilent.detail, /expected FAIL/, name);
  }
});

test('CX-04: commented, template-literal, and concatenated network imports fail AUTH-1', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, stmt] of [
    ['cx04_comment_side', "import /* x */ 'node:net';"],
    ['cx04_comment_from', "import { createServer as cs } from /* x */ 'node:net'; void cs;"],
    ['cx04_tpl_import', "void import(`node:net`);"],
    ['cx04_concat_import', "void import('node:' + 'net');"],
    ['cx04_tpl_require', "const r = () => require(`net`); void r;"],
  ]) {
    const altered = baseServer.replace(
      "import { createInterface } from 'node:readline';",
      `import { createInterface } from 'node:readline';\n${stmt}`
    );
    const manifest = captureWithCustomServer(name, altered);
    assert.match(manifest.authorizationBoundary.networkAccess, /network module import pattern detected in: fixture\/server\.mjs/, name);
    assert.equal(status(manifest, 'AUTH-1'), 'FAIL', name);
  }
});

test('CX-02: duplicate unsolicited response IDs are counted in duplicate responses', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'echo_text') { send({ jsonrpc: '2.0', id: 999, result: {} }); send({ jsonrpc: '2.0', id: 999, result: {} }); } return result(id, out);"
  );
  const manifest = captureWithCustomServer('cx02_unsol_dup', altered);
  const proc = manifest.checks.find((c) => c.id === 'PROC-1');
  assert.equal(proc.status, 'INCONCLUSIVE');
  assert.match(proc.reason, /unsolicited messages 2/);
  assert.match(proc.reason, /duplicate responses 1/);
});

test('CX-01/CX-05: non-object error fields (null, string, array) are malformed_response', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, errExpr] of [
    ['err_null', 'null'],
    ['err_str', "'x'"],
    ['err_arr', '[]'],
  ]) {
    const altered = baseServer.replace(
      "return result(id, out);",
      `if (params && params.name === 'write_fixture_record') return send({ jsonrpc: '2.0', id, error: ${errExpr} }); return result(id, out);`
    );
    const manifest = captureWithCustomServer(name, altered);
    const authInv = manifest.invocations.find((i) => i.requestId === 7);
    assert.equal(authInv.observedOutcome, 'malformed_response', name);
    assert.equal(status(manifest, 'INV-1'), 'INCONCLUSIVE', name);
    assert.equal(status(manifest, 'INV-2'), 'FAIL', name);
    assert.equal(status(manifest, 'AUTH-1'), 'INCONCLUSIVE', name);
  }
});

test('CX-01: invalid content blocks in CallToolResult are malformed_response', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  for (const [name, contentExpr] of [
    ['blk_null', '[null]'],
    ['blk_empty', '[{}]'],
    ['blk_num_text', "[{ type: 'text', text: 123 }]"],
  ]) {
    const altered = baseServer.replace(
      "return result(id, out);",
      `if (params && params.name === 'lookup_fixture_record' && params.arguments && params.arguments.id === 'rec-999') return send({ jsonrpc: '2.0', id, result: { isError: true, content: ${contentExpr} } }); return result(id, out);`
    );
    const manifest = captureWithCustomServer(name, altered);
    const lookupErr = manifest.invocations.find((i) => i.requestId === 6);
    assert.equal(lookupErr.observedOutcome, 'malformed_response', name);
    assert.equal(status(manifest, 'INV-1'), 'INCONCLUSIVE', name);
    assert.equal(status(manifest, 'INV-2'), 'FAIL', name);
  }
});

test('CX-05: empty initialize result or paginated tools/list marks AUTH-1 INCONCLUSIVE', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const emptyInit = baseServer.replace(
    'return result(id, res);',
    'return result(id, {});'
  );
  const mInit = captureWithCustomServer('cx05_empty_init', emptyInit);
  assert.equal(status(mInit, 'INIT-1'), 'INCONCLUSIVE');
  assert.equal(status(mInit, 'AUTH-1'), 'INCONCLUSIVE');

  const pagedTools = baseServer.replace(
    "if (method === 'tools/list') return result(id, { tools: TOOLS });",
    "if (method === 'tools/list') return result(id, { tools: TOOLS, nextCursor: 'page-2' });"
  );
  const mTools = captureWithCustomServer('cx05_paged_tools', pagedTools);
  assert.equal(status(mTools, 'TOOLS-1'), 'INCONCLUSIVE');
  assert.equal(status(mTools, 'AUTH-1'), 'INCONCLUSIVE');
});

test('TOOLS-1: tools array containing null does not crash and marks TOOLS-1 and AUTH-1 INCONCLUSIVE', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "if (method === 'tools/list') return result(id, { tools: TOOLS });",
    "if (method === 'tools/list') return result(id, { tools: [null] });"
  );
  const manifest = captureWithCustomServer('tools_null_entry', altered);
  assert.equal(status(manifest, 'TOOLS-1'), 'INCONCLUSIVE');
  assert.equal(status(manifest, 'AUTH-1'), 'INCONCLUSIVE');
});

test('PROC-1: JSON literal null line counts as unsolicited, not a parse error', () => {
  const baseServer = readFileSync(join(ROOT, 'fixture', 'server.mjs'), 'utf8');
  const altered = baseServer.replace(
    "return result(id, out);",
    "if (params && params.name === 'echo_text') { process.stdout.write('null\\n'); } return result(id, out);"
  );
  const manifest = captureWithCustomServer('proc_json_null', altered);
  const proc = manifest.checks.find((c) => c.id === 'PROC-1');
  assert.equal(proc.status, 'INCONCLUSIVE');
  assert.match(proc.reason, /unsolicited messages 1/);
  assert.match(proc.reason, /parse errors 0/);
  const nullEntry = manifest.transcript.find((e) => e.direction === 'server->client' && e.message === null);
  assert.ok(nullEntry);
  assert.equal(nullEntry.parseError, false);
});
