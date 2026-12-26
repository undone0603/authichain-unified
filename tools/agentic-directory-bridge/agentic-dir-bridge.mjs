#!/usr/bin/env node
/**
 * agentic-dir-bridge.mjs
 * Zero-dependency, Node 18+ & Windows PowerShell 5.1 friendly CLI bridge for
 * read-only discovery, MCP tool cataloging, and safe A2A dry-run pings.
 *
 * Guardrails:
 * - $0 spend by default: NO paid x402 calls unless --allow-paid is explicitly passed.
 * - Safe dry-run by default for a2a-ping (never sends POST unless --live is passed).
 * - Strips bearer tokens, API keys, and secret-looking fields before writing JSONL logs.
 * - Tracks outcome_unknown unless a response is verified back with a concrete result.
 * - Hard blocks explicitly excluded hosts.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

const DEFAULT_LOG_FILE = 'agentic-dir-bridge.log.jsonl';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (compatible; AuthiChain-AgenticBridge/1.0; +https://authichain.com)';
const DEFAULT_TIMEOUT_MS = 15000;

const BLOCKED_HOSTS = [
  'masterailabs.com',
  'poems.lorepunk.ai',
  'masterlabs.ai',
  'ai.0757.top',
];

function checkBlocked(rawUrl) {
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  for (const blocked of BLOCKED_HOSTS) {
    if (host === blocked || host.endsWith('.' + blocked)) {
      throw new Error(`Blocked host by guardrail policy: ${host}`);
    }
  }
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {
    dryRun: true,
    live: false,
    allowPaid: false,
    lang: 'en',
    log: DEFAULT_LOG_FILE,
    message: 'Read-only capability handshake ping (no commercial pitch).',
    timeoutMs: DEFAULT_TIMEOUT_MS,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') {
      flags.dryRun = true;
      flags.live = false;
    } else if (a === '--live') {
      flags.live = true;
      flags.dryRun = false;
    } else if (a === '--allow-paid') {
      flags.allowPaid = true;
    } else if (a === '--json') {
      flags.json = true;
    } else if (a === '--lang' && argv[i + 1]) {
      flags.lang = argv[++i];
    } else if (a === '--log' && argv[i + 1]) {
      flags.log = argv[++i];
    } else if (a === '--message' && argv[i + 1]) {
      flags.message = argv[++i];
    } else if (a === '--timeout' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) flags.timeoutMs = n;
    } else if (!a.startsWith('--')) {
      positionals.push(a);
    }
  }
  return { command: positionals[0] || 'help', target: positionals[1] || '', flags };
}

function redactSecrets(value) {
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Bearer [REDACTED]')
      .replace(/(sk-|ghp_|gho_|ghs_|xoxb-|pk_live_|rk_live_|AIza)[A-Za-z0-9_\-]{10,}/g, '$1[REDACTED]')
      .replace(/([?&](?:api[_-]?key|token|secret|key|auth)=)[^&\s]+/gi, '$1[REDACTED]');
  }
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(authorization|x-api-key|api[_-]?key|secret|token|read_key|owner_key|private[_-]?key|cookie|set-cookie)$/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return value;
}

function appendLog(logFile, entry) {
  try {
    const resolved = path.resolve(logFile);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const clean = redactSecrets({
      timestamp: new Date().toISOString(),
      ...entry,
    });
    fs.appendFileSync(resolved, JSON.stringify(clean) + '\n', 'utf8');
  } catch (err) {
    process.stderr.write(`[warn] failed to append JSONL log: ${err.message}\n`);
  }
}

async function timedFetch(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const text = await res.text();
    const latencyMs = Math.round(performance.now() - t0);
    return { ok: res.ok, status: res.status, headers: res.headers, text, latencyMs, error: null };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    return { ok: false, status: null, headers: new Headers(), text: '', latencyMs, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonOrSse(text, contentType = '') {
  const trimmed = (text || '').trim();
  if (!trimmed) return null;
  if (contentType.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    const lines = trimmed.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          return JSON.parse(payload);
        } catch {
          // keep scanning
        }
      }
    }
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function analyzeX402Catalog(parsed) {
  const result = { freeCount: 0, paidCount: 0, samplePaid: [], sampleFree: [] };
  if (!parsed || typeof parsed !== 'object') return result;

  const list = Array.isArray(parsed.routes)
    ? parsed.routes
    : Array.isArray(parsed.endpoints)
      ? parsed.endpoints
      : Array.isArray(parsed.accepts)
        ? parsed.accepts
        : Array.isArray(parsed.resources)
          ? parsed.resources
          : [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const label = item.path || item.route || item.resource || item.url || item.name || '(route)';
    const price = item.price ?? item.priceUsd ?? item.maxAmountRequired ?? item.amount ?? null;
    const isPaid =
      item.paid === true ||
      (price !== null && String(price) !== '0' && String(price) !== '$0' && Number(String(price).replace(/[^0-9.]/g, '')) > 0);
    if (isPaid) {
      result.paidCount++;
      if (result.samplePaid.length < 5) result.samplePaid.push(label);
    } else {
      result.freeCount++;
      if (result.sampleFree.length < 5) result.sampleFree.push(label);
    }
  }
  return result;
}

async function cmdDiscover(target, flags) {
  if (!target) throw new Error('Usage: node agentic-dir-bridge.mjs discover <url>');
  const base = target.startsWith('http://') || target.startsWith('https://') ? target : 'https://' + target;
  checkBlocked(base);
  const origin = new URL(base).origin;

  const paths = [
    '/.well-known/agent-card.json',
    '/.well-known/mcp/server-card',
    '/.well-known/x402',
    '/llms.txt',
  ];

  const checks = [];
  for (const p of paths) {
    const url = origin + p;
    const res = await timedFetch(url, { method: 'GET', headers: { Accept: 'application/json, text/plain, */*' } }, flags.timeoutMs);
    const acao = res.headers.get('access-control-allow-origin');
    const aceh = res.headers.get('access-control-expose-headers');
    const ct = res.headers.get('content-type') || '';
    const entry = {
      path: p,
      url,
      status: res.status,
      latencyMs: res.latencyMs,
      contentType: ct,
      acao,
      aceh,
      bytes: Buffer.byteLength(res.text, 'utf8'),
      error: res.error,
    };

    if (res.status === 200) {
      if (p === '/.well-known/agent-card.json') {
        const card = parseJsonOrSse(res.text, ct);
        if (card) {
          entry.agentName = card.name || null;
          entry.protocolVersion = card.protocolVersion || card.version || null;
          entry.hasIconUrl = Boolean(card.iconUrl);
          entry.iconUrl = card.iconUrl || null;
          entry.hasSignatures = Array.isArray(card.signatures) && card.signatures.length > 0;
          entry.skillsCount = Array.isArray(card.skills) ? card.skills.length : 0;
          entry.a2aUrl = card.url || null;
          entry.clue = /llm|agent|mcp|a2a|reasoning|gpt|claude|gemini/i.test(JSON.stringify(card)) ? 'agentic_or_llm' : 'static_card';
        }
      } else if (p === '/.well-known/x402') {
        const catalog = parseJsonOrSse(res.text, ct);
        const x402Stats = analyzeX402Catalog(catalog);
        entry.x402 = x402Stats;
      } else if (p === '/llms.txt') {
        entry.clue = /mcp|a2a|x402|dry_run|tool|endpoint/i.test(res.text) ? 'llm_aware_index' : 'static_llms_txt';
      }
    }

    checks.push(entry);
    appendLog(flags.log, {
      command: 'discover',
      url,
      httpStatus: res.status,
      latencyMs: res.latencyMs,
      lang: flags.lang,
      mode: 'read_only',
      outcome: res.status === 200 ? 'ok' : res.error ? 'error' : 'http_' + res.status,
      cors: { acao, aceh },
      bytes: entry.bytes,
      clue: entry.clue || null,
    });
  }

  if (flags.json) {
    console.log(JSON.stringify({ origin, checks }, null, 2));
    return;
  }

  console.log(`\nDiscover: ${origin}`);
  for (const c of checks) {
    const corsTag = c.acao ? `ACAO=${c.acao}` : 'ACAO=none';
    const extra = [];
    if (c.hasIconUrl !== undefined) extra.push(`iconUrl=${c.hasIconUrl}`);
    if (c.hasSignatures !== undefined) extra.push(`signatures=${c.hasSignatures}`);
    if (c.skillsCount !== undefined) extra.push(`skills=${c.skillsCount}`);
    if (c.x402) extra.push(`free=${c.x402.freeCount},paid=${c.x402.paidCount}`);
    if (c.clue) extra.push(`clue=${c.clue}`);
    const errPart = c.error ? ` err=${c.error}` : '';
    console.log(`  [${c.status ?? 'ERR'}] ${c.path} (${c.latencyMs}ms, ${c.bytes}B, ${corsTag}${extra.length ? ', ' + extra.join(', ') : ''})${errPart}`);
  }
  console.log(`Log appended -> ${path.resolve(flags.log)}\n`);
}

async function cmdMcpList(target, flags) {
  if (!target) throw new Error('Usage: node agentic-dir-bridge.mjs mcp-list <mcp-url>');
  checkBlocked(target);

  const payload = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
  const res = await timedFetch(
    target,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(payload),
    },
    flags.timeoutMs
  );

  const ct = res.headers.get('content-type') || '';
  const acao = res.headers.get('access-control-allow-origin');
  const parsed = parseJsonOrSse(res.text, ct);
  const tools = parsed && parsed.result && Array.isArray(parsed.result.tools) ? parsed.result.tools : [];

  appendLog(flags.log, {
    command: 'mcp-list',
    url: target,
    httpStatus: res.status,
    latencyMs: res.latencyMs,
    lang: flags.lang,
    mode: 'read_only',
    outcome: res.status === 200 && tools.length > 0 ? 'ok' : res.error ? 'error' : 'empty_or_http_' + res.status,
    cors: { acao },
    transport: ct.includes('text/event-stream') ? 'sse' : 'json',
    toolCount: tools.length,
  });

  if (flags.json) {
    console.log(JSON.stringify({ url: target, status: res.status, latencyMs: res.latencyMs, acao, toolCount: tools.length, tools }, null, 2));
    return;
  }

  console.log(`\nMCP tools/list: ${target}`);
  console.log(`  Status: ${res.status ?? 'ERR'} | Latency: ${res.latencyMs}ms | ACAO: ${acao || 'none'} | Tools: ${tools.length}`);
  if (res.error) console.log(`  Error: ${res.error}`);
  for (const t of tools) {
    const ann = t.annotations || {};
    const ro = ann.readOnlyHint === true ? 'RO' : ann.readOnlyHint === false ? 'RW' : '??';
    const desc = String(t.description || '').split('\n')[0].slice(0, 96);
    console.log(`  - [${ro}] ${t.name}: ${desc}`);
  }
  console.log(`Log appended -> ${path.resolve(flags.log)}\n`);
}

async function cmdA2aPing(target, flags) {
  if (!target) throw new Error('Usage: node agentic-dir-bridge.mjs a2a-ping <a2a-url> [--dry-run|--live] [--allow-paid]');
  checkBlocked(target);

  const messageId = 'bridge-' + crypto.randomUUID();
  const rpcPayload = {
    jsonrpc: '2.0',
    id: messageId,
    method: 'message/send',
    params: {
      message: {
        role: 'user',
        messageId,
        parts: [{ kind: 'text', text: flags.message }],
      },
      metadata: {
        bridge: 'agentic-dir-bridge/1.0',
        dryRun: flags.dryRun,
        lang: flags.lang,
      },
    },
  };

  if (flags.dryRun) {
    appendLog(flags.log, {
      command: 'a2a-ping',
      url: target,
      httpStatus: null,
      latencyMs: 0,
      lang: flags.lang,
      mode: 'dry_run',
      outcome: 'dry_run_built',
      messageId,
      allowPaid: flags.allowPaid,
    });
    if (flags.json) {
      console.log(JSON.stringify({ mode: 'dry_run', target, allowPaid: flags.allowPaid, payload: rpcPayload }, null, 2));
      return;
    }
    console.log(`\nA2A ping (DRY-RUN — no HTTP POST sent): ${target}`);
    console.log(JSON.stringify(rpcPayload, null, 2));
    console.log(`Log appended -> ${path.resolve(flags.log)}\n`);
    return;
  }

  const origin = new URL(target).origin;
  const x402Probe = await timedFetch(origin + '/.well-known/x402', { method: 'GET' }, Math.min(flags.timeoutMs, 8000));
  if (x402Probe.status === 200 && !flags.allowPaid) {
    const stats = analyzeX402Catalog(parseJsonOrSse(x402Probe.text, x402Probe.headers.get('content-type') || ''));
    const targetPath = new URL(target).pathname;
    const matchesPaid = stats.samplePaid.some((p) => String(p).includes(targetPath));
    if (matchesPaid) {
      appendLog(flags.log, {
        command: 'a2a-ping',
        url: target,
        httpStatus: null,
        latencyMs: x402Probe.latencyMs,
        lang: flags.lang,
        mode: 'live_blocked',
        outcome: 'refused_paid_x402',
        messageId,
      });
      throw new Error(`Refused live A2A POST: ${target} appears in paid x402 catalog. Pass --allow-paid only if explicitly authorized.`);
    }
  }

  const res = await timedFetch(
    target,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(rpcPayload),
    },
    flags.timeoutMs
  );

  let outcome = 'outcome_unknown';
  if (res.status === 402 && !flags.allowPaid) {
    outcome = 'refused_paid_x402';
  } else if (res.status === 200) {
    const parsed = parseJsonOrSse(res.text, res.headers.get('content-type') || '');
    if (parsed && parsed.result) {
      outcome = 'verified_response';
    } else if (parsed && parsed.error) {
      outcome = 'rpc_error';
    } else {
      outcome = 'outcome_unknown';
    }
  } else if (res.error) {
    outcome = 'network_error';
  }

  appendLog(flags.log, {
    command: 'a2a-ping',
    url: target,
    httpStatus: res.status,
    latencyMs: res.latencyMs,
    lang: flags.lang,
    mode: 'live',
    outcome,
    messageId,
  });

  console.log(`\nA2A ping (LIVE): ${target}`);
  console.log(`  Status: ${res.status ?? 'ERR'} | Latency: ${res.latencyMs}ms | Outcome: ${outcome}`);
  if (outcome === 'refused_paid_x402') {
    console.log('  Refused paid x402 endpoint (HTTP 402). No payment sent.');
  } else if (outcome === 'outcome_unknown') {
    console.log('  Response did not contain a verified JSON-RPC result; marked outcome_unknown.');
  }
  console.log(`Log appended -> ${path.resolve(flags.log)}\n`);
}

function printHelp() {
  console.log(`agentic-dir-bridge.mjs (zero-dependency, $0 default, dry-run safe)

Usage:
  node agentic-dir-bridge.mjs discover <url> [--json] [--log <file>] [--lang en]
  node agentic-dir-bridge.mjs mcp-list <mcp-url> [--json] [--log <file>] [--lang en]
  node agentic-dir-bridge.mjs a2a-ping <a2a-url> [--dry-run] [--message "..."] [--lang en] [--log <file>]
  node agentic-dir-bridge.mjs a2a-ping <a2a-url> --live [--allow-paid]

Safety defaults:
  - a2a-ping defaults to --dry-run (builds & logs JSON-RPC 2.0 message/send without posting).
  - Refuses paid x402 endpoints unless --allow-paid is explicitly passed.
  - Marks ambiguous live responses as outcome_unknown.
  - Strips bearer tokens, API keys, and secret fields before writing JSONL logs.
`);
}

async function main() {
  const { command, target, flags } = parseArgs(process.argv.slice(2));
  if (command === 'discover') {
    await cmdDiscover(target, flags);
  } else if (command === 'mcp-list') {
    await cmdMcpList(target, flags);
  } else if (command === 'a2a-ping') {
    await cmdA2aPing(target, flags);
  } else {
    printHelp();
  }
}

main().catch((err) => {
  console.error(`[error] ${redactSecrets(err.message)}`);
  process.exit(1);
});
