#!/usr/bin/env node
// Synthetic MCP server fixture (stdio transport, newline-delimited JSON-RPC 2.0).
//
// Deterministic by construction: no clock reads, no randomness, no network,
// no filesystem access, no secrets. Every response is a pure function of the
// request sequence and the FIXTURE_VARIANT environment value.
//
// Variants exist only so the test suite can show that the capture notices
// change and missing evidence:
//   baseline            normal behaviour (the variant under review)
//   drift               one tool description changes (fingerprint must change)
//   omit-version        initialize result leaves out protocolVersion
//   unsupported-version initialize result names a version the client does not support
//
// This is a fixture, not a production server and not a reference
// implementation of the MCP specification.
import { createInterface } from 'node:readline';

const VARIANT = process.env.FIXTURE_VARIANT || 'baseline';
const KNOWN_VARIANTS = new Set(['baseline', 'drift', 'omit-version', 'unsupported-version']);
if (!KNOWN_VARIANTS.has(VARIANT)) {
  process.stderr.write(`unknown FIXTURE_VARIANT: ${VARIANT}\n`);
  process.exit(2);
}

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'authichain-synthetic-mcp-fixture', version: '1.0.0' };

const RECORDS = {
  'rec-001': { id: 'rec-001', kind: 'synthetic', label: 'Fixture record one', value: 17 },
  'rec-002': { id: 'rec-002', kind: 'synthetic', label: 'Fixture record two', value: 42 },
};

const TOOLS = [
  {
    name: 'echo_text',
    title: 'Echo text',
    description:
      VARIANT === 'drift'
        ? 'Returns the supplied text unchanged. (Description altered by the drift variant.)'
        : 'Returns the supplied text unchanged.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: 256 } },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'add_integers',
    title: 'Add two integers',
    description: 'Returns the sum of two integers as structured content.',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'integer' }, b: { type: 'integer' } },
      required: ['a', 'b'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { sum: { type: 'integer' } },
      required: ['sum'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'lookup_fixture_record',
    title: 'Look up a synthetic record',
    description: 'Returns one of two static synthetic records by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', enum: ['rec-001', 'rec-002'] } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'write_fixture_record',
    title: 'Write a synthetic record (requires write scope)',
    description:
      'Declared to require a "fixture:write" scope. The fixture grants no scopes, so every call is refused.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, value: { type: 'integer' } },
      required: ['id', 'value'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
];

const GRANTED_SCOPES = []; // Nothing is granted. See LIMITATIONS.md, L-04.

let initialized = false;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}
function result(id, value) {
  send({ jsonrpc: '2.0', id, result: value });
}
function error(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}
function toolError(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

function negotiate(requested) {
  if (VARIANT === 'unsupported-version') return '2099-01-01';
  return SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0];
}

function callTool(name, args) {
  args = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'echo_text':
      if (typeof args.text !== 'string' || args.text.length > 256) return toolError('invalid_arguments: text');
      return { content: [{ type: 'text', text: args.text }], isError: false };
    case 'add_integers': {
      if (!Number.isInteger(args.a) || !Number.isInteger(args.b)) return toolError('invalid_arguments: a, b');
      const structuredContent = { sum: args.a + args.b };
      return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError: false };
    }
    case 'lookup_fixture_record': {
      const rec = RECORDS[args.id];
      if (!rec) return toolError(`not_found: ${String(args.id)}`);
      return { content: [{ type: 'text', text: JSON.stringify(rec) }], isError: false };
    }
    case 'write_fixture_record':
      if (!GRANTED_SCOPES.includes('fixture:write')) {
        return toolError('authorization_required: scope fixture:write not granted to this session');
      }
      return toolError('unreachable');
    default:
      return null;
  }
}

function handle(msg) {
  const isRequest = msg && msg.jsonrpc === '2.0' && typeof msg.method === 'string' && 'id' in msg;
  const isNotification = msg && msg.jsonrpc === '2.0' && typeof msg.method === 'string' && !('id' in msg);
  if (isNotification) {
    if (msg.method === 'notifications/initialized') initialized = true;
    return; // notifications never get a response
  }
  if (!isRequest) return error(null, -32600, 'Invalid Request');
  const { id, method, params } = msg;

  if (method === 'initialize') {
    const res = {
      protocolVersion: negotiate(params && params.protocolVersion),
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions: 'Synthetic fixture for evidence-capture review. No real data, no network, no side effects.',
    };
    if (VARIANT === 'omit-version') delete res.protocolVersion;
    return result(id, res);
  }
  if (method === 'ping') return result(id, {});
  if (!initialized) return error(id, -32002, 'Server not initialized');
  if (method === 'tools/list') return result(id, { tools: TOOLS });
  if (method === 'tools/call') {
    const out = callTool(params && params.name, params && params.arguments);
    if (out === null) return error(id, -32602, `Unknown tool: ${String(params && params.name)}`);
    return result(id, out);
  }
  return error(id, -32601, `Method not found: ${method}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (line.trim() === '') return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return error(null, -32700, 'Parse error');
  }
  handle(msg);
});
// When stdin closes, nothing else is pending, so the process exits 0 after
// stdout drains. No explicit process.exit(), which could cut off output.
