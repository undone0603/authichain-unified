// signal-edge: availability shield for signal.authichain.com.
//
// The Signal shop (agentz-dex-terminal) runs on a laptop behind a Cloudflare
// Tunnel. When that laptop or its internet is offline, Cloudflare answers 530
// and every discovery listing sees a dead origin. This Worker sits on
// signal.authichain.com/* and:
//   1. Passes every request through to the tunnel origin unchanged. A Worker
//      subrequest to its own zone goes to the origin, not back into Workers.
//   2. If the origin is unreachable (throw, 502/503/504, 520-527, 530):
//      - free discovery documents are served from a snapshot taken from the
//        live origin, marked with X-Signal-Snapshot so nobody mistakes them
//        for live data;
//      - everything else, including every paid x402 path, gets 503 with
//        Retry-After. It never answers 402 itself, so no agent can pay while
//        nothing can deliver.
// It holds no keys, books no payments and changes no price.

// Snapshots are text modules so they are served byte-for-byte as the origin sent them.
import offer from "./snapshot/offer.json.txt";
import x402 from "./snapshot/x402.json.txt";
import openapi from "./snapshot/openapi.json.txt";
import agentCard from "./snapshot/agent-card.json.txt";
import llms from "./snapshot/llms.txt";

export const SNAPSHOT_TAKEN = "2026-12-25T11:50:00Z";

const JSON_TYPE = "application/json; charset=utf-8";
const TEXT_TYPE = "text/plain; charset=utf-8";

export const SNAPSHOTS = {
  "/offer": [offer, JSON_TYPE],
  "/.well-known/x402": [x402, JSON_TYPE],
  "/openapi.json": [openapi, JSON_TYPE],
  "/.well-known/agent-card.json": [agentCard, JSON_TYPE],
  "/.well-known/agent.json": [agentCard, JSON_TYPE],
  "/llms.txt": [llms, TEXT_TYPE],
};

const ORIGIN_DOWN = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530]);

export function originDown(status) {
  return ORIGIN_DOWN.has(status);
}

export function fallback(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const snap = SNAPSHOTS[path];
  const common = {
    "cache-control": "no-store",
    "x-signal-origin": "offline",
    "access-control-allow-origin": "*",
  };
  if (path === "/" && (request.method === "GET" || request.method === "HEAD")) {
    const overview = {
      service: "AuthiChain Signal",
      status: "offline_snapshot",
      links: {
        offer: "https://signal.authichain.com/offer",
        mcp: "https://signal.authichain.com/mcp",
        agent_card: "https://signal.authichain.com/.well-known/agent-card.json",
        x402_catalog: "https://signal.authichain.com/.well-known/x402",
        documentation: "https://authichain.com",
      },
    };
    return new Response(request.method === "HEAD" ? null : JSON.stringify(overview), {
      status: 200,
      headers: { ...common, "content-type": JSON_TYPE },
    });
  }
  if (snap && (request.method === "GET" || request.method === "HEAD")) {
    return new Response(request.method === "HEAD" ? null : snap[0], {
      status: 200,
      headers: { ...common, "content-type": snap[1], "x-signal-snapshot": SNAPSHOT_TAKEN },
    });
  }
  const body = {
    error: "signal_origin_offline",
    message:
      "The AuthiChain Signal shop is temporarily offline. No payment is requested or accepted while it is down. Retry later.",
    retry_after_seconds: 300,
    catalog_snapshot: "https://signal.authichain.com/.well-known/x402",
    status_page: "https://authichain.com",
  };
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    status: 503,
    headers: { ...common, "content-type": JSON_TYPE, "retry-after": "300" },
  });
}

export default {
  async fetch(request) {
    let res;
    try {
      res = await fetch(request);
    } catch {
      return fallback(request);
    }
    if (originDown(res.status)) return fallback(request);
    return res;
  },
};
