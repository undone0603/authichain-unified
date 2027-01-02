/**
 * shadow-bridge-adapter.mjs
 * Zero-dependency pure Node.js built-ins HTTP adapter for AgentZ shadow events.
 *
 * Compatible with authichain-local-bridge.mjs (127.0.0.1:4099 convention):
 *   1) Run standalone on --port 4100 (default, never collides with 4099).
 *   2) Or import { handleShadowEvent } from "./shadow-bridge-adapter.mjs"
 *      and mount it inside authichain-local-bridge.mjs.
 *
 * Strictly loopback-only (127.0.0.1). Shadow/read-only ingestion only:
 * zero outbound calls, zero secrets, zero auto-posting.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "127.0.0.1";
const DEFAULT_PORT = 4100;
const MAX_EVENTS = 100;
const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_EVENTS_FILE = path.resolve(process.cwd(), "shadow-bridge-events.jsonl");

const recentEvents = [];
let eventsFilePath = DEFAULT_EVENTS_FILE;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid_json"));
      }
    });

    req.on("error", (err) => reject(err));
  });
}

function recordEvent(event) {
  const normalized = {
    ts: typeof event.ts === "string" ? event.ts : new Date().toISOString(),
    source: typeof event.source === "string" ? event.source : "unknown",
    text: typeof event.text === "string" ? event.text : "",
    confidence:
      typeof event.confidence === "number" && Number.isFinite(event.confidence)
        ? Math.round(event.confidence * 1000) / 1000
        : 0,
    suggested_hook:
      typeof event.suggested_hook === "string" ? event.suggested_hook : null,
    received_at: new Date().toISOString(),
  };

  recentEvents.push(normalized);
  if (recentEvents.length > MAX_EVENTS) {
    recentEvents.splice(0, recentEvents.length - MAX_EVENTS);
  }

  fs.appendFileSync(eventsFilePath, JSON.stringify(normalized) + "\n", "utf8");
  return normalized;
}

/**
 * Mountable handler for authichain-local-bridge.mjs.
 * Handles:
 *   - GET  /health
 *   - POST /shadow-event
 *   - GET  /shadow-events
 * Returns true if the request was handled, false otherwise.
 */
export async function handleShadowEvent(req, res) {
  const url = new URL(req.url || "/", `http://${HOST}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/health") {
    sendJson(res, 200, {
      ok: true,
      mode: "shadow-only",
      host: HOST,
      buffered_events: recentEvents.length,
      events_file: path.basename(eventsFilePath),
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/shadow-event") {
    try {
      const body = await readJsonBody(req);
      if (!body || typeof body !== "object" || typeof body.text !== "string") {
        sendJson(res, 400, { ok: false, error: "Expected JSON object with string 'text' field." });
        return true;
      }
      const saved = recordEvent(body);
      sendJson(res, 201, { ok: true, stored: true, event: saved });
    } catch (err) {
      const status = err && err.message === "payload_too_large" ? 413 : 400;
      sendJson(res, status, { ok: false, error: err ? err.message : "bad_request" });
    }
    return true;
  }

  if (req.method === "GET" && pathname === "/shadow-events") {
    sendJson(res, 200, {
      ok: true,
      count: recentEvents.length,
      events: recentEvents,
    });
    return true;
  }

  return false;
}

export function createShadowServer() {
  return http.createServer(async (req, res) => {
    const handled = await handleShadowEvent(req, res);
    if (!handled) {
      sendJson(res, 404, { ok: false, error: "not_found" });
    }
  });
}

function parseCliArgs(argv) {
  let port = DEFAULT_PORT;
  let outFile = DEFAULT_EVENTS_FILE;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
        port = parsed;
      }
      i += 1;
    } else if (arg === "--events-file" && argv[i + 1]) {
      outFile = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { port, outFile };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { port, outFile } = parseCliArgs(process.argv.slice(2));
  eventsFilePath = outFile;

  const server = createShadowServer();
  server.listen(port, HOST, () => {
    console.log(`[shadow-bridge] Listening on http://${HOST}:${port} (shadow-only, loopback)`);
    console.log(`[shadow-bridge] Appending events to ${eventsFilePath}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
