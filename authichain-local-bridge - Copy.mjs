#!/usr/bin/env node
/**
 * authichain-local-bridge.mjs
 *
 * Zero-dependency, strictly read-only local verification bridge / adapter
 * built with pure Node 22 built-in modules:
 *   node:crypto, node:fs, node:http, node:path, node:readline
 *
 * Modes:
 *   --check   (default) Verify local snapshot files and x402 dry-run endpoint.
 *   --serve   Run a strictly read-only GET server bound to 127.0.0.1:4099.
 *   --mcp     Run a minimal stdio JSON-RPC 2.0 MCP adapter.
 *
 * Guardrails:
 *   - Localhost only (127.0.0.1), never 0.0.0.0
 *   - No file writes, no shell commands, no .env or private key reads
 *   - No secrets printed, no wallet actions, no outbound email or git actions
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline";

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_PORT = 4099;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_LOCAL_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB safety cap
const X402_DRY_RUN_URL = "https://authichain.com/api/x402?dry_run=true";
const SERVER_NAME = "authichain-local-bridge";
const SERVER_VERSION = "1.0.0";
const MCP_PROTOCOL_VERSION = "2024-11-05";

const DEFAULT_SNAPSHOTS = Object.freeze([
  Object.freeze({
    file: "bet-2026-12-26-masterailabs.json",
    expectedBytes: 663,
    expectedSha256:
      "3d687fae2bfa6e04c1b455e1c520542bc9516288a9654c54ca0887fa217e774a",
  }),
  Object.freeze({
    file: "bet-2026-12-26-masterailabs.json.ots",
    expectedBytes: 191,
    expectedSha256:
      "fa4305fe5ad8384a7f8e998fadb5c9fd5cf7496c82782b68cbf86350fd7ad8ff",
  }),
]);

const BLOCKED_NAME_PATTERNS = Object.freeze([
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /secret/i,
  /credential/i,
  /private[_-]?key/i,
  /\.npmrc$/i,
  /\.netrc$/i,
]);

function isBlockedFileName(filePath) {
  const parts = filePath.split(/[\\/]+/);
  return parts.some((segment) =>
    BLOCKED_NAME_PATTERNS.some((pattern) => pattern.test(segment))
  );
}

function isWithinBaseDir(baseDir, candidatePath) {
  const relative = path.relative(baseDir, candidatePath);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function normalizeSha256(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(trimmed)) return null;
  return trimmed;
}

function parseArgs(argv) {
  const opts = {
    mode: "check",
    port: DEFAULT_PORT,
    baseDir: process.cwd(),
    file: null,
    expectedSha256: null,
    expectedBytes: null,
    skipNetwork: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--check") {
      opts.mode = "check";
    } else if (arg === "--serve") {
      opts.mode = "serve";
    } else if (arg === "--mcp") {
      opts.mode = "mcp";
    } else if (arg === "--skip-network") {
      opts.skipNetwork = true;
    } else if (arg === "--port" && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${argv[i]}`);
      }
      opts.port = parsed;
    } else if (arg === "--base-dir" && i + 1 < argv.length) {
      opts.baseDir = path.resolve(argv[++i]);
    } else if (arg === "--file" && i + 1 < argv.length) {
      opts.file = argv[++i];
    } else if (arg === "--expected-sha256" && i + 1 < argv.length) {
      opts.expectedSha256 = argv[++i];
    } else if (arg === "--expected-bytes" && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`Invalid --expected-bytes value: ${argv[i]}`);
      }
      opts.expectedBytes = parsed;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  return opts;
}

function printHelp() {
  const text = [
    `${SERVER_NAME} v${SERVER_VERSION} (read-only, localhost-only)`,
    "",
    "Usage:",
    "  node authichain-local-bridge.mjs --check [options]",
    "  node authichain-local-bridge.mjs --serve [--port 4099] [--base-dir <dir>]",
    "  node authichain-local-bridge.mjs --mcp [--base-dir <dir>]",
    "",
    "Options:",
    "  --check                    Verify snapshot files and x402 dry-run (default)",
    "  --serve                    Start GET-only HTTP adapter on 127.0.0.1",
    "  --mcp                      Start stdio JSON-RPC 2.0 MCP adapter",
    `  --port <num>               HTTP port for --serve (default: ${DEFAULT_PORT})`,
    "  --base-dir <path>          Base directory for local files (default: cwd)",
    "  --file <path>              Custom file to verify in --check mode",
    "  --expected-sha256 <hex>    Expected SHA-256 digest for --file",
    "  --expected-bytes <num>     Expected byte length for --file",
    "  --skip-network             Skip remote x402 dry-run GET in --check mode",
    "  --help, -h                 Show this help message",
    "",
    "HTTP GET routes (--serve):",
    "  GET /health",
    "  GET /verify/bet",
    "  GET /verify/x402-dry-run",
    "  GET /verify/all",
  ].join("\n");
  process.stdout.write(`${text}\n`);
}

function verifySingleFile(baseDir, spec) {
  const targetInput = spec.file;
  const expectedBytes =
    typeof spec.expectedBytes === "number" ? spec.expectedBytes : null;
  const expectedSha256Raw = spec.expectedSha256 ?? null;
  const expectedSha256 =
    expectedSha256Raw === null ? null : normalizeSha256(expectedSha256Raw);

  if (expectedSha256Raw !== null && expectedSha256 === null) {
    return {
      file: targetInput,
      ok: false,
      exists: false,
      error: "expectedSha256 must be a 64-character hexadecimal string",
    };
  }

  if (typeof targetInput !== "string" || targetInput.trim() === "") {
    return {
      file: String(targetInput ?? ""),
      ok: false,
      exists: false,
      error: "file path must be a non-empty string",
    };
  }

  if (isBlockedFileName(targetInput)) {
    return {
      file: targetInput,
      ok: false,
      exists: false,
      error: "reading sensitive filenames is disallowed by guardrail",
    };
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedPath = path.resolve(resolvedBase, targetInput);

  if (isBlockedFileName(resolvedPath)) {
    return {
      file: targetInput,
      ok: false,
      exists: false,
      error: "reading sensitive filenames is disallowed by guardrail",
    };
  }

  if (spec.restrictToBaseDir !== false && !isWithinBaseDir(resolvedBase, resolvedPath)) {
    return {
      file: targetInput,
      ok: false,
      exists: false,
      error: "path must remain within base directory",
    };
  }

  let stat;
  try {
    stat = fs.lstatSync(resolvedPath);
  } catch (err) {
    return {
      file: targetInput,
      ok: false,
      exists: false,
      error: err.code === "ENOENT" ? "file not found" : `stat failed: ${err.code || err.message}`,
    };
  }

  if (!stat.isFile()) {
    return {
      file: targetInput,
      ok: false,
      exists: true,
      error: stat.isSymbolicLink()
        ? "symbolic links are not read by guardrail"
        : "target is not a regular file",
    };
  }

  if (stat.size > MAX_LOCAL_FILE_BYTES) {
    return {
      file: targetInput,
      ok: false,
      exists: true,
      actualBytes: stat.size,
      error: `file exceeds ${MAX_LOCAL_FILE_BYTES} byte safety limit`,
    };
  }

  let data;
  try {
    data = fs.readFileSync(resolvedPath);
  } catch (err) {
    return {
      file: targetInput,
      ok: false,
      exists: true,
      error: `read failed: ${err.code || err.message}`,
    };
  }

  const actualBytes = data.byteLength;
  const actualSha256 = crypto.createHash("sha256").update(data).digest("hex");
  const bytesMatch = expectedBytes === null ? null : actualBytes === expectedBytes;
  const sha256Match =
    expectedSha256 === null ? null : actualSha256 === expectedSha256;

  const ok =
    (bytesMatch === null || bytesMatch === true) &&
    (sha256Match === null || sha256Match === true);

  return {
    file: targetInput,
    ok,
    exists: true,
    actualBytes,
    expectedBytes,
    bytesMatch,
    actualSha256,
    expectedSha256,
    sha256Match,
  };
}

function verifyBetSnapshots(baseDir) {
  const results = DEFAULT_SNAPSHOTS.map((spec) =>
    verifySingleFile(baseDir, {
      ...spec,
      restrictToBaseDir: true,
    })
  );
  return {
    ok: results.every((r) => r.ok),
    baseDir: path.resolve(baseDir),
    checkedAt: new Date().toISOString(),
    files: results,
  };
}

async function checkX402DryRun() {
  const checkedAt = new Date().toISOString();
  try {
    const response = await fetch(X402_DRY_RUN_URL, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    const status = response.status;
    const contentType = response.headers.get("content-type") || "";
    const rawBody = await response.text();
    let body = null;
    try {
      body = JSON.parse(rawBody);
    } catch {
      body = null;
    }

    const charged =
      body && typeof body === "object" && "charged" in body
        ? body.charged
        : null;
    const ok = response.ok && charged === false;

    return {
      ok,
      url: X402_DRY_RUN_URL,
      status,
      contentType,
      charged,
      checkedAt,
      ...(body && typeof body === "object"
        ? { responseSummary: sanitizeResponseSummary(body) }
        : { rawSnippet: rawBody.slice(0, 240) }),
    };
  } catch (err) {
    return {
      ok: false,
      url: X402_DRY_RUN_URL,
      status: null,
      charged: null,
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function sanitizeResponseSummary(body) {
  const allowedKeys = [
    "ok",
    "status",
    "dry_run",
    "dryRun",
    "charged",
    "network",
    "scheme",
    "version",
    "message",
  ];
  const summary = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      summary[key] = body[key];
    }
  }
  return summary;
}

async function runVerifyAll(baseDir, skipNetwork = false) {
  const bet = verifyBetSnapshots(baseDir);
  const x402 = skipNetwork
    ? { ok: null, skipped: true, url: X402_DRY_RUN_URL }
    : await checkX402DryRun();
  const ok = skipNetwork ? bet.ok : bet.ok && x402.ok;
  return {
    ok,
    mode: "check",
    readOnly: true,
    checkedAt: new Date().toISOString(),
    bet,
    x402DryRun: x402,
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body, "utf8"),
    ...extraHeaders,
  });
  res.end(body);
}

function startHttpServer(opts) {
  const server = http.createServer(async (req, res) => {
    const method = req.method || "";
    if (method !== "GET") {
      sendJson(
        res,
        405,
        { ok: false, error: "Method not allowed; strictly GET only" },
        { Allow: "GET" }
      );
      return;
    }

    const requestUrl = new URL(req.url || "/", `http://${LOOPBACK_HOST}:${opts.port}`);
    const pathname = requestUrl.pathname;

    try {
      if (pathname === "/health") {
        sendJson(res, 200, {
          ok: true,
          service: SERVER_NAME,
          version: SERVER_VERSION,
          mode: "serve",
          readOnly: true,
          bind: LOOPBACK_HOST,
          port: opts.port,
          nodeVersion: process.version,
          baseDir: path.resolve(opts.baseDir),
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (pathname === "/verify/bet") {
        const result = verifyBetSnapshots(opts.baseDir);
        sendJson(res, result.ok ? 200 : 200, result);
        return;
      }

      if (pathname === "/verify/x402-dry-run") {
        const result = await checkX402DryRun();
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/verify/all") {
        const result = await runVerifyAll(opts.baseDir, false);
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: "Not found",
        routes: [
          "GET /health",
          "GET /verify/bet",
          "GET /verify/x402-dry-run",
          "GET /verify/all",
        ],
      });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.on("error", (err) => {
    process.stderr.write(`${SERVER_NAME} server error: ${err.message}\n`);
    process.exitCode = 1;
  });

  server.listen(opts.port, LOOPBACK_HOST, () => {
    const info = {
      ok: true,
      service: SERVER_NAME,
      mode: "serve",
      readOnly: true,
      url: `http://${LOOPBACK_HOST}:${opts.port}`,
      baseDir: path.resolve(opts.baseDir),
      routes: [
        "/health",
        "/verify/bet",
        "/verify/x402-dry-run",
        "/verify/all",
      ],
    };
    process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
  });

  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const MCP_TOOLS = Object.freeze([
  {
    name: "verify_local_snapshot",
    description:
      "Read-only SHA-256 and byte-length verification of the default bet snapshot files or a single relative file inside the configured base directory.",
    inputSchema: {
      type: "object",
      properties: {
        file: {
          type: "string",
          description:
            "Optional relative file path within base directory. Omit to verify both default bet-2026-12-26-masterailabs snapshot files.",
        },
        expectedSha256: {
          type: "string",
          description: "Optional 64-char hex SHA-256 digest when verifying a custom file.",
        },
        expectedBytes: {
          type: "integer",
          minimum: 0,
          description: "Optional expected byte count when verifying a custom file.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "check_x402_dry_run",
    description:
      "Read-only GET check against https://authichain.com/api/x402?dry_run=true to confirm charged is false.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
]);

function writeRpc(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function writeRpcResult(id, result) {
  writeRpc({ jsonrpc: "2.0", id, result });
}

function writeRpcError(id, code, message) {
  writeRpc({ jsonrpc: "2.0", id, error: { code, message } });
}

function startMcpServer(opts) {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      writeRpcError(null, -32700, "Parse error");
      return;
    }

    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      writeRpcError(msg?.id ?? null, -32600, "Invalid Request");
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const id = hasId ? msg.id : null;

    if (!hasId) {
      // Notification (e.g., notifications/initialized) - no response required.
      return;
    }

    try {
      if (msg.method === "initialize") {
        writeRpcResult(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
        });
        return;
      }

      if (msg.method === "ping") {
        writeRpcResult(id, {});
        return;
      }

      if (msg.method === "tools/list") {
        writeRpcResult(id, { tools: MCP_TOOLS });
        return;
      }

      if (msg.method === "tools/call") {
        const params = msg.params && typeof msg.params === "object" ? msg.params : {};
        const toolName = params.name;
        const toolArgs = params.arguments && typeof params.arguments === "object" ? params.arguments : {};

        if (toolName === "verify_local_snapshot") {
          let result;
          if (typeof toolArgs.file === "string" && toolArgs.file.trim() !== "") {
            result = verifySingleFile(opts.baseDir, {
              file: toolArgs.file,
              expectedSha256: toolArgs.expectedSha256 ?? null,
              expectedBytes:
                typeof toolArgs.expectedBytes === "number"
                  ? toolArgs.expectedBytes
                  : null,
              restrictToBaseDir: true,
            });
          } else {
            result = verifyBetSnapshots(opts.baseDir);
          }

          writeRpcResult(id, {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: !result.ok,
          });
          return;
        }

        if (toolName === "check_x402_dry_run") {
          const result = await checkX402DryRun();
          writeRpcResult(id, {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: !result.ok,
          });
          return;
        }

        writeRpcError(id, -32602, `Unknown tool: ${String(toolName)}`);
        return;
      }

      writeRpcError(id, -32601, `Method not found: ${msg.method}`);
    } catch (err) {
      writeRpcError(
        id,
        -32603,
        err instanceof Error ? err.message : String(err)
      );
    }
  });
}

async function runCliCheck(opts) {
  if (opts.file !== null) {
    const fileResult = verifySingleFile(opts.baseDir, {
      file: opts.file,
      expectedSha256: opts.expectedSha256,
      expectedBytes: opts.expectedBytes,
      restrictToBaseDir: false,
    });
    const x402 = opts.skipNetwork
      ? { ok: null, skipped: true, url: X402_DRY_RUN_URL }
      : await checkX402DryRun();
    const payload = {
      ok: opts.skipNetwork ? fileResult.ok : fileResult.ok && x402.ok,
      mode: "check",
      readOnly: true,
      checkedAt: new Date().toISOString(),
      file: fileResult,
      x402DryRun: x402,
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    process.exitCode = payload.ok ? 0 : 1;
    return;
  }

  const payload = await runVerifyAll(opts.baseDir, opts.skipNetwork);
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exitCode = payload.ok ? 0 : 1;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }

  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.mode === "serve") {
    startHttpServer(opts);
    return;
  }

  if (opts.mode === "mcp") {
    startMcpServer(opts);
    return;
  }

  await runCliCheck(opts);
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
