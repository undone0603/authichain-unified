#!/usr/bin/env node
// Evidence capture for the synthetic MCP fixture.
//
// Spawns fixture/server.mjs over stdio with a scrubbed environment, runs a
// fixed request script, and writes a deterministic evidence manifest: the
// canonical (RFC 8785-style) JSON bytes of the manifest object, with no
// trailing newline. Same source + same Node major => same bytes => same SHA-256.
//
// Usage:
//   node capture.mjs [--out evidence/manifest.json] [--variant baseline]
//
// The manifest contains no clock values, host names, user names, absolute
// paths or environment values. Runtime details that legitimately differ
// between operators (full Node version, platform) are printed to stdout for
// the operator's own notes and are NOT part of the hashed manifest.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { canonicalize, canonicalSha256, sha256Hex } from './lib/canonical.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SERVER = join(ROOT, 'fixture', 'server.mjs');
const SOURCE_FILES = ['fixture/server.mjs', 'capture.mjs', 'lib/canonical.mjs'];
const CLIENT_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const REQUESTED_VERSION = '2025-11-25';
const RESPONSE_TIMEOUT_MS = 5000;
const STATUSES = ['PASS', 'FAIL', 'HOLD', 'INCONCLUSIVE', 'NOT_APPLICABLE'];
const NET_MODULES = ['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns'];
const NET_IMPORT_RE = new RegExp(`(?:\\bfrom\\s+|\\bimport\\s+|\\bimport\\s*\\(\\s*|\\brequire\\s*\\(\\s*)['"\`](?:node:)?(?:${NET_MODULES.join('|')})(?:/[^'"\`]*)?['"\`]`);
function hasNetworkImport(source) {
  const stripped = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' ');
  if (NET_IMPORT_RE.test(stripped)) return true;
  let folded = stripped;
  for (let i = 0; i < 8; i++) {
    const next = folded.replace(/(['"`])([^'"`\\]*)\1\s*\+\s*(['"`])([^'"`\\]*)\3/g, '$1$2$4$1');
    if (next === folded) break;
    folded = next;
  }
  return NET_IMPORT_RE.test(folded);
}

const LIMITATIONS = [
  { id: 'L-01', text: 'Synthetic fixture only; says nothing about any production MCP server or AuthiChain system.' },
  { id: 'L-02', text: 'Covers the handshake-era lifecycle (initialize, notifications/initialized) negotiated at 2025-11-25; the stateless 2026-07-28 server/discover era is not exercised.' },
  { id: 'L-03', text: 'stdio transport only; HTTP transports, sessions, and OAuth-based MCP authorization are not exercised.' },
  { id: 'L-04', text: 'The authorization boundary is what the client supplied plus what the server reported; a tool-level refusal is server self-report, not proof of enforcement.' },
  { id: 'L-05', text: 'serverInfo is self-asserted; the manifest binds evidence to local source-file digests, not to a signed build or attestation.' },
  { id: 'L-06', text: 'The manifest cannot embed the Git commit that contains it; the commit binding is the published expected SHA-256 at that commit.' },
  { id: 'L-07', text: 'Canonicalization follows RFC 8785 rules for the value types present but was not run against an external JCS conformance suite.' },
  { id: 'L-08', text: 'Output-schema check is a subset check (type, required, additionalProperties, primitive property types), not a full JSON Schema validator.' },
  { id: 'L-09', text: 'Determinism verified only on the pinned Node.js version on Linux; other versions or platforms may differ (for example CRLF checkouts change source digests).' },
  { id: 'L-10', text: 'No-network is checked statically by the preflight and by code review, not enforced by an OS sandbox during capture.' },
  { id: 'L-11', text: 'A self-run determinism test is not independent reproduction; claim C1 stays HOLD until an independent operator reproduces it.' },
  { id: 'L-12', text: 'Fixed, small request plan: five invocations, one negative case and one authorization case. No fuzzing, concurrency, cancellation, progress, resources, prompts, sampling, or elicitation.' },
  { id: 'L-13', text: 'The capture client and the fixture are written by the same party; agreement between them is not conformance evidence.' },
  { id: 'L-14', text: 'SHA-256 detects change; it does not authenticate origin. Anyone can recompute the same digest. Nothing in the package is signed.' },
  { id: 'L-15', text: 'Tool answers are not checked for semantic correctness: INV-2 compares outcome type and OUT-1 checks subset output schema only.' },
];

function parseArgs(argv) {
  const out = { out: join(ROOT, 'evidence', 'manifest.json'), variant: 'baseline' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out.out = argv[++i];
    else if (argv[i] === '--variant') out.variant = argv[++i];
    else if (argv[i] === '--help') {
      console.log('usage: node capture.mjs [--out FILE] [--variant baseline|drift|omit-version|unsupported-version]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${argv[i]}`);
      process.exit(2);
    }
  }
  return out;
}

// ---- tiny output-schema subset check (see L-08) ----
function primitiveOk(schema, v) {
  if (!schema || typeof schema.type !== 'string') return true;
  switch (schema.type) {
    case 'integer': return Number.isInteger(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'string': return typeof v === 'string';
    case 'boolean': return typeof v === 'boolean';
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'array': return Array.isArray(v);
    default: return false;
  }
}
function outputSchemaCheck(schema, structured) {
  if (!schema) return { status: 'NOT_APPLICABLE', reason: 'tool declares no outputSchema' };
  if (structured === undefined) return { status: 'FAIL', reason: 'outputSchema declared but no structuredContent returned' };
  if (!primitiveOk(schema, structured)) return { status: 'FAIL', reason: 'structuredContent type mismatch' };
  for (const k of schema.required || []) {
    if (!(k in structured)) return { status: 'FAIL', reason: `missing required property ${k}` };
  }
  for (const [k, v] of Object.entries(structured)) {
    const ps = schema.properties && schema.properties[k];
    if (!ps && schema.additionalProperties === false) return { status: 'FAIL', reason: `unexpected property ${k}` };
    if (ps && !primitiveOk(ps, v)) return { status: 'FAIL', reason: `property ${k} type mismatch` };
  }
  return { status: 'PASS', reason: 'subset check: type, required, additionalProperties, primitive property types' };
}

function overallOf(checks) {
  const s = new Set(checks.map((c) => c.status));
  if (s.has('FAIL')) return 'FAIL';
  if (s.has('HOLD')) return 'HOLD';
  if (s.has('INCONCLUSIVE')) return 'INCONCLUSIVE';
  return 'PASS';
}

async function run({ variant }) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { FIXTURE_VARIANT: variant }, // scrubbed: nothing else is inherited
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stderrChunks = [];
  child.stderr.on('data', (c) => stderrChunks.push(c));
  const exited = new Promise((res) => child.on('close', (code, signal) => res({ code, signal })));

  const transcript = [];
  let seq = 0;
  const pending = new Map();
  const unsolicited = [];
  const parseErrors = [];
  const duplicateIds = [];
  const seenResponseIds = new Set();
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    let msg = null;
    let isParseError = false;
    try { msg = JSON.parse(line); } catch { isParseError = true; }
    transcript.push({ seq: ++seq, direction: 'server->client', lineSha256: sha256Hex(Buffer.from(line, 'utf8')), message: msg, parseError: isParseError });
    if (isParseError) {
      parseErrors.push(seq);
      unsolicited.push(seq);
    } else if (msg && typeof msg === 'object' && msg.id !== undefined && msg.method === undefined) {
      const isDuplicate = seenResponseIds.has(msg.id);
      seenResponseIds.add(msg.id);
      if (msg.jsonrpc === '2.0' && pending.has(msg.id) && !isDuplicate) {
        const r = pending.get(msg.id);
        pending.delete(msg.id);
        r(msg);
      } else {
        if (isDuplicate) duplicateIds.push(seq);
        unsolicited.push(seq);
      }
    } else {
      unsolicited.push(seq);
    }
  });

  function write(msg) {
    const line = JSON.stringify(msg);
    transcript.push({ seq: ++seq, direction: 'client->server', lineSha256: sha256Hex(Buffer.from(line, 'utf8')), message: msg, parseError: false });
    child.stdin.write(line + '\n');
  }
  function request(id, method, params) {
    const p = new Promise((res) => {
      pending.set(id, res);
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); res(null); } }, RESPONSE_TIMEOUT_MS).unref();
    });
    write({ jsonrpc: '2.0', id, method, params });
    return p;
  }

  // 1. initialize
  const initReq = {
    protocolVersion: REQUESTED_VERSION,
    capabilities: {},
    clientInfo: { name: 'authichain-fixture-capture', version: '1.0.0' },
  };
  const initRes = await request(1, 'initialize', initReq);
  // 2. initialized notification
  write({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  // 3. tools/list
  const listRes = await request(2, 'tools/list', {});
  const listResult = isPlainObj(listRes) && !Object.hasOwn(listRes, 'error') && isPlainObj(listRes.result) ? listRes.result : null;
  const rawTools = (listResult && Array.isArray(listResult.tools)) ? listResult.tools : [];
  const tools = rawTools.filter((t) => isPlainObj(t));
  const allToolsObjects = rawTools.length === tools.length;
  const hasNextCursor = Boolean(
    listResult && listResult.nextCursor !== undefined && listResult.nextCursor !== null && listResult.nextCursor !== ''
  );

  // 4. fixed invocation script
  const plan = [
    { id: 3, tool: 'echo_text', arguments: { text: 'fixture-input-001' }, expect: 'result' },
    { id: 4, tool: 'add_integers', arguments: { a: 2, b: 3 }, expect: 'result' },
    { id: 5, tool: 'lookup_fixture_record', arguments: { id: 'rec-001' }, expect: 'result' },
    { id: 6, tool: 'lookup_fixture_record', arguments: { id: 'rec-999' }, expect: 'tool_error' },
    { id: 7, tool: 'write_fixture_record', arguments: { id: 'rec-001', value: 1 }, expect: 'authorization_denied' },
  ];
  const invocations = [];
  for (const step of plan) {
    const res = await request(step.id, 'tools/call', { name: step.tool, arguments: step.arguments });
    const toolDef = tools.find((t) => t.name === step.tool);
    const isObj = isPlainObj(res);
    const hasResult = isObj && Object.hasOwn(res, 'result') && res.result !== undefined;
    const hasError = isObj && Object.hasOwn(res, 'error') && res.error !== undefined;
    const hasIsError = hasResult && isPlainObj(res.result) && Object.hasOwn(res.result, 'isError') && res.result.isError !== undefined;
    let outcome;
    if (res === null) outcome = 'no_response';
    else if (hasResult === hasError) outcome = 'malformed_response';
    else if (hasError) outcome = isPlainObj(res.error) ? 'jsonrpc_error' : 'malformed_response';
    else if (!isPlainObj(res.result)) outcome = 'malformed_response';
    else if (!Array.isArray(res.result.content)) outcome = 'malformed_response';
    else if (hasIsError && typeof res.result.isError !== 'boolean') outcome = 'malformed_response';
    else if (res.result.content.some((c) => !isPlainObj(c) || typeof c.type !== 'string' || (c.type === 'text' && typeof c.text !== 'string'))) outcome = 'malformed_response';
    else if (res.result.isError === true) {
      const text = res.result.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ');
      outcome = /^authorization_required/.test(text) ? 'authorization_denied' : 'tool_error';
    } else outcome = 'result';
    invocations.push({
      requestId: step.id,
      tool: step.tool,
      arguments: step.arguments,
      argumentsSha256: canonicalSha256(step.arguments),
      expectedOutcome: step.expect,
      observedOutcome: outcome,
      matchesExpectation: outcome === step.expect,
      responseSha256: res === null ? null : canonicalSha256(res),
      outputSchemaCheck: outcome === 'result' && res && res.result && !res.result.isError
        ? outputSchemaCheck(toolDef && toolDef.outputSchema, res.result.structuredContent)
        : { status: 'NOT_APPLICABLE', reason: 'no successful result to check' },
    });
  }

  child.stdin.end();
  const exit = await Promise.race([
    exited,
    new Promise((res) => setTimeout(() => res({ code: null, signal: 'timeout' }), RESPONSE_TIMEOUT_MS).unref()),
  ]);
  if (exit.signal === 'timeout') child.kill('SIGKILL');
  const stderr = Buffer.concat(stderrChunks);

  // ---- fingerprints ----
  const toolFingerprints = tools
    .map((t) => ({
      name: t.name,
      toolSha256: canonicalSha256(t),
      inputSchemaSha256: t.inputSchema ? canonicalSha256(t.inputSchema) : null,
      outputSchemaSha256: t.outputSchema ? canonicalSha256(t.outputSchema) : null,
      annotationsSha256: t.annotations ? canonicalSha256(t.annotations) : null,
      descriptionSha256: typeof t.description === 'string' ? sha256Hex(Buffer.from(t.description, 'utf8')) : null,
    }))
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  const toolsetSha256 = canonicalSha256(toolFingerprints.map(({ name, toolSha256 }) => ({ name, toolSha256 })));

  // ---- negotiated version ----
  const initResult = isPlainObj(initRes) && !Object.hasOwn(initRes, 'error') && isPlainObj(initRes.result) ? initRes.result : null;
  const negotiated = initResult && typeof initResult.protocolVersion === 'string' ? initResult.protocolVersion : null;

  // ---- source digests & static network-import evidence (CX-04) ----
  const sourceEntries = SOURCE_FILES.map((sp) => {
    const buf = readFileSync(join(ROOT, sp));
    return { path: sp, sha256: sha256Hex(buf), text: buf.toString('utf8') };
  });
  const sourceDigests = sourceEntries.map(({ path, sha256 }) => ({ path, sha256 }));
  const networkImportHits = sourceEntries
    .filter((e) => hasNetworkImport(e.text))
    .map((e) => e.path);
  const networkAccess = networkImportHits.length === 0
    ? 'no static or dynamic network module imports detected in fixture/server.mjs, capture.mjs, or lib/canonical.mjs at capture time; not OS-sandboxed (L-10)'
    : `network module import pattern detected in: ${networkImportHits.join(', ')}; not OS-sandboxed (L-10)`;

  // ---- authorization boundary ----
  const denied = invocations.filter((i) => i.observedOutcome === 'authorization_denied');
  const authorizationBoundary = {
    transport: 'stdio',
    specContext: 'MCP authorization (OAuth) is defined for HTTP-based transports; stdio servers obtain credentials from their environment. Neither is exercised here.',
    credentialsSuppliedByClient: [],
    environmentVariableNamesPassedToServer: ['FIXTURE_VARIANT'],
    inheritedEnvironment: false,
    scopesGrantedToSession: [],
    toolsDeclaringWriteOrDestructive: toolFingerprints
      .filter((f) => { const t = tools.find((x) => x.name === f.name); return t && t.annotations && (t.annotations.readOnlyHint === false || t.annotations.destructiveHint === true); })
      .map((f) => f.name),
    observedDenials: denied.map((d) => ({ requestId: d.requestId, tool: d.tool, responseSha256: d.responseSha256 })),
    networkAccess,
  };

  // ---- checks ----
  const checks = [];
  const add = (id, claim, status, reason) => checks.push({ id, claim, status, reason });

  const initWellFormed = Boolean(initResult && isPlainObj(initResult.serverInfo) && isPlainObj(initResult.capabilities));
  add('INIT-1', 'C2', initWellFormed ? 'PASS' : 'INCONCLUSIVE',
    initWellFormed ? 'initialize response received with serverInfo and capabilities' : 'no well-formed initialize result with object serverInfo and capabilities recorded');
  if (negotiated === null) add('VER-1', 'C2', 'INCONCLUSIVE', 'initialize result has no protocolVersion; version is not inferred');
  else if (!CLIENT_VERSIONS.includes(negotiated)) add('VER-1', 'C2', 'FAIL', `server answered ${negotiated}, which the client does not support`);
  else add('VER-1', 'C2', 'PASS', `requested ${REQUESTED_VERSION}, server answered ${negotiated}`);
  const toolsComplete = listResult !== null && !hasNextCursor && allToolsObjects && tools.length > 0 && tools.every((t) => typeof t.name === 'string' && t.name.length > 0 && isPlainObj(t.inputSchema));
  add('TOOLS-1', 'C2', toolsComplete ? 'PASS' : 'INCONCLUSIVE',
    hasNextCursor
      ? `${tools.length} tools listed on first page; tools/list returned nextCursor so pagination is incomplete`
      : `${tools.length} tools listed and fingerprinted`);
  const allAnswered = invocations.every((i) => i.observedOutcome !== 'no_response' && i.observedOutcome !== 'malformed_response');
  add('INV-1', 'C2', allAnswered ? 'PASS' : 'INCONCLUSIVE', allAnswered ? 'every planned invocation received a well-formed response' : 'one or more invocations received no response or a malformed response');
  const unexpected = invocations.filter((i) => !i.matchesExpectation);
  add('INV-2', 'C2', unexpected.length === 0 ? 'PASS' : 'FAIL',
    unexpected.length === 0 ? 'every invocation outcome matched the fixed plan' : `unexpected outcomes for request ids ${unexpected.map((u) => u.requestId).join(',')}`);
  const schemaChecks = invocations.map((i) => i.outputSchemaCheck.status).filter((s) => s !== 'NOT_APPLICABLE');
  add('OUT-1', 'C2', schemaChecks.length === 0 ? 'NOT_APPLICABLE' : schemaChecks.every((s) => s === 'PASS') ? 'PASS' : 'FAIL',
    'structuredContent vs declared outputSchema, subset check (L-08)');
  const hasBoundaryEvidence = initWellFormed
    && toolsComplete
    && allAnswered
    && invocations.some((i) => i.requestId === 7 && i.observedOutcome !== 'no_response' && i.observedOutcome !== 'malformed_response');
  add('AUTH-1', 'C2',
    networkImportHits.length > 0 ? 'FAIL' : !hasBoundaryEvidence ? 'INCONCLUSIVE' : 'PASS',
    networkImportHits.length > 0
      ? `network module import pattern detected in: ${networkImportHits.join(', ')}`
      : !hasBoundaryEvidence
        ? 'authorization boundary incomplete: missing initialize, tools/list, well-formed invocation responses, or authorization check response'
        : 'authorization boundary recorded from capture evidence: transport, credentials supplied (none), environment names, scopes granted (none), observed denials');
  add('AUTH-2', 'C3', 'INCONCLUSIVE',
    denied.length > 0
      ? 'server reported authorization_required for the write tool; this is self-report and does not prove enforcement (L-04)'
      : 'no authorization denial observed; enforcement cannot be assessed (L-04)');
  add('ID-1', 'C3', 'HOLD', 'serverInfo is self-asserted; no signed build or attestation binds the running process to a published artifact (L-05)');
  const procClean = stderr.length === 0 && exit.code === 0 && unsolicited.length === 0 && parseErrors.length === 0 && duplicateIds.length === 0;
  add('PROC-1', 'C2', procClean ? 'PASS' : 'INCONCLUSIVE',
    `server exit code ${exit.code === null ? 'none' : exit.code}, stderr bytes ${stderr.length}, unsolicited messages ${unsolicited.length}, parse errors ${parseErrors.length}, duplicate responses ${duplicateIds.length}`);
  add('REPRO-1', 'C1', 'HOLD', 'awaiting an independent operator run; a self-run determinism test is not independent reproduction (L-11)');
  for (const c of checks) if (!STATUSES.includes(c.status)) throw new Error(`bad status ${c.status}`);

  const manifest = {
    schema: 'authichain-mcp-fixture-evidence/v1',
    method: { name: 'Interoperability Assurance Methodology', version: '1.0.0', status: 'proposed; not a standard, certification, or security audit' },
    fixture: { name: 'authichain-synthetic-mcp-fixture', variant, synthetic: true },
    environment: { runtime: 'node', nodeMajor: Number(process.versions.node.split('.')[0]) },
    sourceDigests,
    initialize: {
      request: initReq,
      requestSha256: canonicalSha256(initReq),
      response: initRes,
      responseSha256: initRes === null ? null : canonicalSha256(initRes),
    },
    protocolVersion: { requested: REQUESTED_VERSION, clientSupported: CLIENT_VERSIONS, negotiated },
    tools: { count: tools.length, toolsetSha256, fingerprints: toolFingerprints },
    authorizationBoundary,
    invocations,
    transcript,
    server: { exitCode: exit.code, signal: exit.signal === 'timeout' ? 'timeout' : exit.signal, stderrBytes: stderr.length, stderrSha256: sha256Hex(stderr) },
    checks,
    overall: overallOf(checks),
    overallRule: 'FAIL if any check FAILs; else HOLD if any HOLD; else INCONCLUSIVE if any INCONCLUSIVE; else PASS. NOT_APPLICABLE is neutral. Missing evidence is never counted as PASS.',
    limitations: LIMITATIONS,
  };
  return manifest;
}

const args = parseArgs(process.argv.slice(2));
const manifest = await run(args);
const bytes = Buffer.from(canonicalize(manifest), 'utf8');
mkdirSync(dirname(args.out), { recursive: true });
writeFileSync(args.out, bytes);
const digest = sha256Hex(bytes);
console.log(JSON.stringify({
  manifest: relative(process.cwd(), args.out) || args.out,
  manifestSha256: digest,
  bytes: bytes.length,
  overall: manifest.overall,
  variant: args.variant,
  operatorNotes_notHashed: { node: process.version, platform: process.platform, arch: process.arch },
}, null, 2));
