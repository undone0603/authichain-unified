/**
 * Authentic Economy Training Platform routes mounted on workers/authichain-com.
 *
 * Stateless, zero database bindings, zero secrets, zero PII storage.
 * Progress tracking runs purely client-side via localStorage.
 *
 * Required Notice: Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain).
 * Commercial licenses: zachary@authichain.com
 */
import { getMlDsa87Readiness, type MlDsa87Env } from "./pq/mldsa87";

export interface TrainingTrack {
  id: string;
  slug: string;
  title: string;
  summary: string;
  objectives: string[];
  sourceRefs: string[];
  labIds: string[];
  verificationNote: string;
  license: string;
}

export interface TrainingLab {
  id: string;
  scenarioNumber: number;
  title: string;
  command: string;
  verificationType:
    | "repository_self_test"
    | "local_execution"
    | "simulation"
    | "ci_verification";
  statusNote: string;
}

export const REQUIRED_NOTICE =
  "Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com";

export const INTEGRITY_VS_RIGHTS_NOTICE =
  "SHA-256 digests prove byte integrity relative to a reference snapshot only; they do NOT prove ownership, copyright clearance, or legal permission.";

export const TRAINING_TRACKS: readonly TrainingTrack[] = [
  {
    id: "T01",
    slug: "foundations",
    title: "Authentic Economy Foundations",
    summary:
      "Two-rail separation (AuthiChain trust vs. AgentZ operations), the 6-step verification flow, and the 7 non-collapsible evidence states.",
    objectives: [
      "Separate trust authority from autonomous execution authority.",
      "Map actions across PROPOSED -> AUTHORIZED -> EXECUTING -> COMPLETED -> EVIDENCE_CAPTURED -> INDEPENDENTLY_VERIFIED -> ACCEPTED.",
      "Explain why AuthiChain retains core value with every payment integration removed.",
    ],
    sourceRefs: [
      "training/authentic-economy/AUTHENTIC-ECONOMY-FOUNDATIONS.md",
      "LICENSE",
      "NOTICE",
    ],
    labIds: ["LAB-01"],
    verificationNote:
      "Architecture doctrine; self-tests do not constitute independent verification.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T02",
    slug: "authichain",
    title: "AuthiChain Developer Training",
    summary:
      "Offline verification under protocol/ (Apache-2.0), GS1 Digital Link resolution vs. verification, JWKS, and revocation handling.",
    objectives: [
      "Verify signed records, detect tampering, and check expiry/revocation offline.",
      "Distinguish URI resolution and database registration from proof of physical authenticity.",
      "Inspect live Ed25519 JWKS and public revocation manifests.",
    ],
    sourceRefs: [
      "protocol/SPEC.md",
      "protocol/verifier.mjs",
      "workers/gs1-resolver/src/clone.ts",
    ],
    labIds: ["LAB-01", "LAB-02", "LAB-03", "LAB-04", "LAB-05"],
    verificationNote:
      "protocol/ Vitest (34/34) and GS1 strip-types scripts (17/17) are local self-tests.",
    license: "Apache-2.0 (protocol/) | PolyForm SB/NC 1.0.0 (workers/)",
  },
  {
    id: "T03",
    slug: "qron",
    title: "QRON Implementation",
    summary:
      "Living QR presentation layer at qron.space, shared resolution helpers, operator stdio registry MCP, and honest status tracking.",
    objectives: [
      "Separate visual QR presentation from cryptographic verification.",
      "Contrast live workers/qron-space against scaffolded workers/authichain-qron-provenance.",
      "Apply the mcp/manifest.json rule: a registry row does not inspect a physical product.",
    ],
    sourceRefs: [
      "workers/qron-space",
      "workers/authichain-qron-provenance/STATUS.md",
      "mcp/manifest.json",
    ],
    labIds: ["LAB-03"],
    verificationNote:
      "qron.space returns HTTP 200; authichain-qron-provenance is scaffolded and not deployed.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T04",
    slug: "govchain",
    title: "GovChain Applications",
    summary:
      "Shared trust primitives for public-sector and contractor workflows, separating live edge code from Python simulation stubs.",
    objectives: [
      "Inspect workers/govchain-us edge routes and shared estate helpers.",
      "Identify hardcoded simulation stubs (agentz/core/gov.py:verify_grant_proposal).",
      "Avoid claiming government adoption, certification, or ATO without evidence.",
    ],
    sourceRefs: [
      "workers/govchain-us/src/index.ts",
      "agentz/core/gov.py",
      "agentz/tests/test_govchain_grant_proposal.py",
    ],
    labIds: ["LAB-15"],
    verificationNote:
      "Zero government adoption, certification, or agency ATO claimed.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T05",
    slug: "strainchain",
    title: "StrainChain Applications",
    summary:
      "Regulated physical-goods provenance metadata vs. accredited laboratory and regulatory certification boundaries.",
    objectives: [
      "Separate self-reported batch metadata and LLM narratives from verified lab certificates.",
      "Identify mock fixtures in agentz/core/strain.py:get_mock_lab_results.",
      "Design honest provenance copy for regulated goods.",
    ],
    sourceRefs: [
      "workers/strainchain-io",
      "agentz/core/strain.py",
      "training/authentic-economy/STRAINCHAIN-CASE-STUDY.md",
    ],
    labIds: ["LAB-03"],
    verificationNote:
      "Provenance records are not independent laboratory or regulatory certifications.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T06",
    slug: "agentz",
    title: "AgentZ Operator Training",
    summary:
      "Bounded autonomous execution, durable D1/SQLite queues, leases, retry ceilings, replay prevention, and least-privilege remediation.",
    objectives: [
      "Enforce read_only_public authorization inside SQLite CHECK constraints.",
      "Recover stalled or pre-lease running rows once with outcome='unknown'.",
      "Apply 7-tier conflict precedence to real repository contradictions.",
    ],
    sourceRefs: [
      "agentz/cloudflare-mcp/migrations/0003_scheduler_recovery.sql",
      "agentz/cloudflare-mcp/scheduler-recovery.test.mjs",
      "agentz/core/health.py",
    ],
    labIds: ["LAB-11", "LAB-15"],
    verificationNote:
      "scheduler-recovery.test.mjs (8/8) uses in-memory node:sqlite.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T07",
    slug: "mcp-a2a",
    title: "MCP & A2A Interoperability",
    summary:
      "Public hosted Streamable HTTP MCP (v1.5.0) vs. operator stdio MCP (v1.0.0), A2A v1.0 Agent Cards, and independent appraisal.",
    objectives: [
      "Inspect MCP tool schemas and confirm unpaid endpoints fail closed with HTTP 402.",
      "Validate A2A Agent Cards and l0/1.0 handshakes with CORS preflight checks.",
      "Isolate vendored upstream drift (CONF-005) rather than patching downstream.",
    ],
    sourceRefs: [
      "server.json",
      "mcp/manifest.json",
      "workers/authichain-com/src/mcp-routes.ts",
    ],
    labIds: ["LAB-06", "LAB-07", "LAB-08", "LAB-09", "LAB-10"],
    verificationNote:
      "Tool discovery never constitutes permission to invoke mutating tools.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T08",
    slug: "security",
    title: "Trust and Security Engineering",
    summary:
      "Zero Trust least-privilege probes, Durable Object secret-caching lessons, PQC agility (quantum_safe: false), and 2026 SBOM gaps.",
    objectives: [
      "Verify live endpoints after secret rotation (DO signerPromise caching lesson).",
      "Scope remaining supabase_service_key callers behind mediation (CONF-006).",
      "Distinguish classical Ed25519 signing from post-quantum readiness.",
    ],
    sourceRefs: [
      "agentz/core/health.py",
      "agentz/core/pulse.py",
      "workers/authichain-signal/src/track-record.mjs",
    ],
    labIds: ["LAB-14", "LAB-15"],
    verificationNote:
      "No NSA, CISA, NIST, FedRAMP, SOC 2, FIPS 140-3, or CNSA 2.0 certification claimed.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T09",
    slug: "autonomous-commerce",
    title: "Autonomous Commerce (Gift Concierge)",
    summary:
      "End-to-end $0 sandbox lifecycle: Discover -> Compare -> Authorize -> Purchase -> Verify -> Reconcile with live checkout disabled.",
    objectives: [
      "Keep autonomous product research strictly separate from owner purchase authorization.",
      "Verify zero producer imports inside the independent verifier via AST check.",
      "Reject synthetic, duplicate, and own-wallet transfers from revenue reports.",
    ],
    sourceRefs: [
      "agentz/core/gift_concierge.py",
      "scripts/verification/gift_concierge_verifier.py",
      "scripts/x402-inbound-receipts.test.mjs",
    ],
    labIds: ["LAB-12", "LAB-13", "LAB-14"],
    verificationNote:
      "live_checkout_enabled: false; verified settled external revenue is $0.00.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
  {
    id: "T10",
    slug: "infrastructure",
    title: "Infrastructure and Operations",
    summary:
      "Cloudflare Workers, D1, Durable Objects, Supabase Postgres/Drizzle, CircleCI/AppVeyor, Vercel deploy guards, and optional Starlink transport.",
    objectives: [
      "Recognize canonical deployment banners vs. superseded historical docs (docs/NETWORK.md).",
      "Machine-verify source_sha === deployed_sha === tests.integration.sha.",
      "Operate reliably under free-tier caps (5-cron limit, multi-CI fallback).",
    ],
    sourceRefs: [
      "docs/NETWORK.md",
      "docs/ESTATE.md",
      "agentz/cloudflare-mcp/verify-release-evidence.mjs",
    ],
    labIds: ["LAB-14", "LAB-15"],
    verificationNote:
      "External SaaS dashboards (Notion, Airtable, ClickUp, HubSpot, GitLab, Vercel) are not connected to runtime workers.",
    license: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
  },
];

export const TRAINING_LABS: readonly TrainingLab[] = [
  {
    id: "LAB-01",
    scenarioNumber: 1,
    title: "Signed-record verification",
    command: "npx vitest run protocol/verifier.test.mjs",
    verificationType: "repository_self_test",
    statusNote: "Offline verification under Apache-2.0",
  },
  {
    id: "LAB-02",
    scenarioNumber: 2,
    title: "Tamper detection",
    command: "npx vitest run protocol/jws.test.mjs",
    verificationType: "repository_self_test",
    statusNote: "Rejects altered payloads and bad signatures",
  },
  {
    id: "LAB-03",
    scenarioNumber: 3,
    title: "Identifier resolution vs. verification",
    command:
      "node --experimental-strip-types workers/gs1-resolver/src/gs1.test.ts",
    verificationType: "repository_self_test",
    statusNote: "STATUS_COPY proves/doesNot; not_found stays neutral",
  },
  {
    id: "LAB-04",
    scenarioNumber: 4,
    title: "Attestation validation",
    command: "npx vitest run protocol/draft-record.test.mjs",
    verificationType: "repository_self_test",
    statusNote: "Validates canonical attestation fields",
  },
  {
    id: "LAB-05",
    scenarioNumber: 5,
    title: "Revocation and expiry",
    command:
      "node --experimental-strip-types workers/gs1-resolver/src/clone.test.ts",
    verificationType: "repository_self_test",
    statusNote: "Terminal revoked/cloned states never downgrade",
  },
  {
    id: "LAB-06",
    scenarioNumber: 6,
    title: "MCP discovery",
    command: "curl -sS https://authichain.com/mcp",
    verificationType: "local_execution",
    statusNote: "Read-only hosted endpoint (v1.5.0)",
  },
  {
    id: "LAB-07",
    scenarioNumber: 7,
    title: "MCP tool-schema inspection",
    command: "cat server.json mcp/manifest.json",
    verificationType: "local_execution",
    statusNote: "Distinguish hosted /mcp vs. operator stdio bundle",
  },
  {
    id: "LAB-08",
    scenarioNumber: 8,
    title: "Safe tool invocation",
    command: 'curl -sS "https://authichain.com/api/x402?dry_run=true"',
    verificationType: "local_execution",
    statusNote: "Dry-run only; unpaid GET /api/x402 returns 402",
  },
  {
    id: "LAB-09",
    scenarioNumber: 9,
    title: "A2A Agent Card inspection",
    command: "curl -sS https://authichain.com/.well-known/agent-card.json",
    verificationType: "local_execution",
    statusNote: "Compare against isolated CONF-005 drift",
  },
  {
    id: "LAB-10",
    scenarioNumber: 10,
    title: "A2A messaging verification",
    command:
      "python -m pytest -q agentz/tests/test_a2a_client.py agentz/tests/test_a2a_evidence.py",
    verificationType: "repository_self_test",
    statusNote: "Verifies client & evidence semantics",
  },
  {
    id: "LAB-11",
    scenarioNumber: 11,
    title: "AgentZ workflow authorization",
    command: "node --test agentz/cloudflare-mcp/scheduler-recovery.test.mjs",
    verificationType: "simulation",
    statusNote: "In-memory node:sqlite CHECK(read_only_public)",
  },
  {
    id: "LAB-12",
    scenarioNumber: 12,
    title: "Gift Concierge research",
    command: "python -m pytest -v agentz/tests/test_gift_concierge.py",
    verificationType: "simulation",
    statusNote: "Zero owner/payment secrets passed to browser",
  },
  {
    id: "LAB-13",
    scenarioNumber: 13,
    title: "Owner approval boundaries",
    command:
      "python -m pytest -v scripts/verification/test_gift_concierge_verifier.py",
    verificationType: "repository_self_test",
    statusNote: "Zero agentz imports; live_checkout_enabled=False",
  },
  {
    id: "LAB-14",
    scenarioNumber: 14,
    title: "SHA-256 evidence verification",
    command:
      "python training/authentic-economy/15-provenance/validate_training_ecosystem.py",
    verificationType: "local_execution",
    statusNote:
      "Also callable statelessly via POST /api/training/verify-exercise",
  },
  {
    id: "LAB-15",
    scenarioNumber: 15,
    title: "CI and release-gate analysis",
    command:
      "node agentz/cloudflare-mcp/verify-release-evidence.mjs training/authentic-economy/REPRODUCIBLE-LABS/fixtures/synthetic-release-evidence.json",
    verificationType: "ci_verification",
    statusNote: "Positive fixture exits 0; tampered SHA exits 1",
  },
];

interface KnowledgeQuestion {
  answer: string;
  explanation: string;
}

const KNOWLEDGE_CHECKS: Readonly<Record<string, KnowledgeQuestion>> = {
  resolution_vs_verification: {
    answer: "no",
    explanation:
      "Resolution maps an identifier URI to records/linksets; verification checks cryptographic signatures, expiry, revocation, and policy.",
  },
  two_rail_separation: {
    answer: "authichain",
    explanation:
      "AuthiChain owns trust, authorization, and verification (payment-independent); AgentZ owns bounded autonomous execution.",
  },
  checksum_vs_rights: {
    answer: "integrity_only",
    explanation:
      "A SHA-256 checksum proves byte integrity relative to a reference snapshot only; it does NOT prove copyright ownership or legal clearance.",
  },
  synthetic_revenue: {
    answer: "never",
    explanation:
      "Synthetic fixtures and duplicate/own-wallet transfers must never be reported as settled external customer revenue.",
  },
  owner_approval_boundary: {
    answer: "invalidated",
    explanation:
      "Any material change (merchant, quantity, return policy, or +$0.01 total) invalidates the prior owner approval receipt.",
  },
};

const MAX_VERIFY_BYTES = 8192;
const HEX_64_RE = /^[a-f0-9]{64}$/i;

const HTML_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function jsonRes(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
  method = "GET"
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...CORS_HEADERS,
    ...extraHeaders,
  };
  return new Response(
    method === "HEAD" ? null : JSON.stringify(body, null, 2),
    {
      status,
      headers,
    }
  );
}

function htmlRes(body: string, status = 200, method = "GET"): Response {
  return new Response(method === "HEAD" ? null : body, {
    status,
    headers: HTML_HEADERS,
  });
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function pageShell(title: string, innerHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${esc(title)} — AuthiChain Authentic Economy Training</title>
  <style>
    :root { --bg:#f8fafc; --card:#ffffff; --ink:#0f172a; --muted:#475569; --accent:#4f46e5; --border:#e2e8f0; --ok:#15803d; --warn:#b45309; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); line-height:1.55; }
    header, main, footer { max-width:980px; margin:0 auto; padding:20px; }
    nav a { margin-right:16px; color:var(--accent); text-decoration:none; font-weight:600; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:18px; margin:14px 0; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(270px,1fr)); gap:14px; }
    .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; background:#eef2ff; color:var(--accent); font-weight:600; }
    .muted { color:var(--muted); font-size:14px; }
    code, pre { background:#f1f5f9; border-radius:6px; padding:2px 6px; font-family:ui-monospace,Consolas,monospace; font-size:13px; }
    pre { padding:12px; overflow-x:auto; }
    button { background:var(--accent); color:#fff; border:0; border-radius:6px; padding:8px 14px; cursor:pointer; font-weight:600; }
    input, select, textarea { width:100%; padding:8px; border:1px solid var(--border); border-radius:6px; margin:6px 0 10px; font:inherit; }
    .notice { border-left:4px solid var(--warn); background:#fffbeb; padding:12px; border-radius:6px; font-size:14px; }
    footer { border-top:1px solid var(--border); font-size:13px; color:var(--muted); margin-top:24px; }
  </style>
</head>
<body>
  <header>
    <nav aria-label="Training navigation">
      <a href="/">AuthiChain</a>
      <a href="/training">Training Hub</a>
      <a href="/training/labs">15 Practical Labs</a>
      <a href="/api/training/catalog">JSON Catalog</a>
      <a href="/trust">Trust Posture</a>
    </nav>
  </header>
  <main>${innerHtml}</main>
  <footer>
    <p><strong>Required Notice:</strong> ${esc(REQUIRED_NOTICE)}</p>
    <p>${esc(INTEGRITY_VS_RIGHTS_NOTICE)}</p>
    <p>Self-tests are not independent verification. Verified settled external revenue: $0.00. Live checkout on Gift Concierge: disabled. No NSA/CISA/CNSA 2.0 certification claimed.</p>
  </footer>
</body>
</html>`;
}

function renderHubHtml(): string {
  const trackCards = TRAINING_TRACKS.map(
    t => `<article class="card">
      <span class="badge">${esc(t.id)}</span>
      <h3><a href="/training/tracks/${esc(t.slug)}">${esc(t.title)}</a></h3>
      <p class="muted">${esc(t.summary)}</p>
      <label><input type="checkbox" data-track-id="${esc(t.id)}" style="width:auto;margin-right:6px" />Mark reviewed (local browser only)</label>
    </article>`
  ).join("");

  const inner = `
    <h1>Authentic Economy Training Platform</h1>
    <p>Practical engineering training grounded in the real <code>undone0603/authichain-unified</code> codebase: <strong>AuthiChain</strong> (trust infrastructure, payment-independent) &times; <strong>AgentZ</strong> (bounded autonomous execution).</p>
    <div class="notice">
      <strong>Status &amp; Transparency:</strong> Public educational MVP (zero database, zero PII, zero discretionary spend). Prices listed in the commercial catalog ($49&ndash;$99 entry, $250 kit, $99&ndash;$249 workshops, $1,500+ enterprise) are unvalidated hypotheses. The $250 done-for-you MCP/A2A Verification Service is strictly separate from the $250 Practitioner Training Kit.
    </div>
    <section class="card">
      <h2>Local Progress Tracker</h2>
      <p id="progress-summary" class="muted">0 of ${TRAINING_TRACKS.length} tracks marked reviewed in this browser (stored in localStorage only; never transmitted).</p>
    </section>
    <h2>10 Training Tracks</h2>
    <div class="grid">${trackCards}</div>
    <section class="card">
      <h2>Interactive Stateless Verifier</h2>
      <p class="muted">Calls <code>POST /api/training/verify-exercise</code> (stateless self-check; zero data stored).</p>
      <h3>Knowledge Check</h3>
      <label for="kc-q">Question</label>
      <select id="kc-q">
        <option value="resolution_vs_verification">Does resolving a GS1 identifier prove physical authenticity?</option>
        <option value="two_rail_separation">Which rail owns trust and verification independently of payments?</option>
        <option value="checksum_vs_rights">What does a SHA-256 checksum prove?</option>
        <option value="synthetic_revenue">When may synthetic test transfers be reported as revenue?</option>
        <option value="owner_approval_boundary">What happens if an agent changes the approved total by +$0.01?</option>
      </select>
      <label for="kc-a">Answer token</label>
      <input id="kc-a" placeholder="e.g. no, authichain, integrity_only, never, invalidated" />
      <button type="button" id="kc-btn">Check Answer</button>
      <pre id="kc-out">Ready.</pre>
      <h3>SHA-256 Evidence Verifier</h3>
      <label for="sha-payload">Payload (UTF-8)</label>
      <textarea id="sha-payload" rows="2">authentic-economy-sample-record</textarea>
      <label for="sha-expected">Expected SHA-256 (64 hex chars)</label>
      <input id="sha-expected" placeholder="Enter 64-character SHA-256 hex digest" />
      <button type="button" id="sha-btn">Verify Digest</button>
      <pre id="sha-out">Ready.</pre>
    </section>
    <script>
      (function () {
        var key = 'ae_training_progress_v1';
        var state = {};
        try { state = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) {}
        var boxes = document.querySelectorAll('input[data-track-id]');
        function render() {
          var count = 0;
          boxes.forEach(function (b) { if (state[b.dataset.trackId]) { b.checked = true; count++; } });
          var el = document.getElementById('progress-summary');
          if (el) el.textContent = count + ' of ' + boxes.length + ' tracks marked reviewed in this browser (stored in localStorage only; never transmitted).';
        }
        boxes.forEach(function (b) {
          b.addEventListener('change', function () {
            state[b.dataset.trackId] = b.checked;
            try { localStorage.setItem(key, JSON.stringify(state)); } catch (e) {}
            render();
          });
        });
        render();
        document.getElementById('kc-btn').addEventListener('click', function () {
          fetch('/api/training/verify-exercise', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'knowledge_check',
              question_id: document.getElementById('kc-q').value,
              answer: document.getElementById('kc-a').value
            })
          }).then(function (r) { return r.json(); }).then(function (d) {
            document.getElementById('kc-out').textContent = JSON.stringify(d, null, 2);
          }).catch(function (err) {
            document.getElementById('kc-out').textContent = String(err);
          });
        });
        document.getElementById('sha-btn').addEventListener('click', function () {
          fetch('/api/training/verify-exercise', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'sha256_verify',
              payload: document.getElementById('sha-payload').value,
              expected_sha256: document.getElementById('sha-expected').value
            })
          }).then(function (r) { return r.json(); }).then(function (d) {
            document.getElementById('sha-out').textContent = JSON.stringify(d, null, 2);
          }).catch(function (err) {
            document.getElementById('sha-out').textContent = String(err);
          });
        });
      })();
    </script>`;
  return pageShell("Training Hub", inner);
}

function renderTrackHtml(track: TrainingTrack): string {
  const objectives = track.objectives.map(o => `<li>${esc(o)}</li>`).join("");
  const refs = track.sourceRefs
    .map(r => `<li><code>${esc(r)}</code></li>`)
    .join("");
  const labs = track.labIds
    .map(id => `<span class="badge">${esc(id)}</span>`)
    .join(" ");
  const inner = `
    <p><a href="/training">&larr; Back to Training Hub</a></p>
    <span class="badge">${esc(track.id)}</span>
    <h1>${esc(track.title)}</h1>
    <p>${esc(track.summary)}</p>
    <div class="card"><h2>Learning Objectives</h2><ul>${objectives}</ul></div>
    <div class="card"><h2>Repository Source References</h2><ul>${refs}</ul></div>
    <div class="card"><h2>Linked Labs &amp; Verification</h2><p>${labs}</p><p class="muted">${esc(track.verificationNote)}</p><p class="muted"><strong>License:</strong> ${esc(track.license)}</p></div>`;
  return pageShell(track.title, inner);
}

function renderLabsHtml(): string {
  const rows = TRAINING_LABS.map(
    l => `<article class="card">
      <span class="badge">${esc(l.id)} &middot; #${l.scenarioNumber}</span>
      <span class="badge">${esc(l.verificationType)}</span>
      <h3>${esc(l.title)}</h3>
      <pre><code>${esc(l.command)}</code></pre>
      <p class="muted">${esc(l.statusNote)}</p>
    </article>`
  ).join("");
  const inner = `
    <p><a href="/training">&larr; Back to Training Hub</a></p>
    <h1>15 Practical $0 Laboratories</h1>
    <p>All exercises use free runtimes and synthetic fixtures. Distinctions tracked explicitly: <code>simulation</code>, <code>local_execution</code>, <code>repository_self_test</code>, <code>ci_verification</code>, <code>independent_verification</code> (none claimed here), and <code>production_execution</code>.</p>
    ${rows}`;
  return pageShell("15 Practical Labs", inner);
}

function buildCatalogPayload(env?: MlDsa87Env, revokedKeyIds: readonly string[] = []) {
  return {
    platform: "Authentic Economy Training Platform",
    version: "1.0.0-draft",
    repository: "https://github.com/undone0603/authichain-unified",
    tracks: TRAINING_TRACKS,
    labs: TRAINING_LABS,
    license_boundaries: {
      root: "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
      protocol: "Apache-2.0",
      required_notice: REQUIRED_NOTICE,
    },
    product_ladder_hypotheses: {
      status: "unvalidated_market_testing_hypotheses",
      verified_settled_external_revenue_usd: "0.00",
      tiers: [
        {
          tier: "FREE",
          offer: "Foundations, architecture guides, intro labs",
          price_usd: "$0",
        },
        {
          tier: "ENTRY",
          offer: "Academy introductory training",
          price_usd: "$49-$99",
        },
        {
          tier: "TECHNICAL_KIT",
          offer: "MCP/A2A Practitioner Kit (self-serve educational)",
          price_usd: "$250",
        },
        {
          tier: "TECHNICAL_SERVICE",
          offer:
            "One-Case MCP/A2A Verification Pilot (distinct done-for-you service)",
          price_usd: "$250",
        },
        {
          tier: "PROFESSIONAL",
          offer: "AuthiChain developer & AgentZ operator workshops",
          price_usd: "$99-$249",
        },
        {
          tier: "ENTERPRISE",
          offer: "Trust engineering workshops & custom education",
          price_usd: "$1,500+",
        },
      ],
    },
    independent_verification: false,
    quantum_safe: getMlDsa87Readiness(env, revokedKeyIds).quantum_safe,
    live_checkout_enabled: false,
    integrity_vs_rights_notice: INTEGRITY_VS_RIGHTS_NOTICE,
  };
}

async function handleVerifyExercise(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return jsonRes(
      { error: "method_not_allowed", allowed: ["POST", "OPTIONS"] },
      405,
      { Allow: "POST, OPTIONS", "Cache-Control": "no-store" }
    );
  }
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return jsonRes(
      { error: "unsupported_content_type", expected: "application/json" },
      400,
      { "Cache-Control": "no-store" }
    );
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_VERIFY_BYTES) {
    return jsonRes(
      { error: "payload_too_large", max_bytes: MAX_VERIFY_BYTES },
      413,
      { "Cache-Control": "no-store" }
    );
  }
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonRes({ error: "invalid_json_body" }, 400, {
        "Cache-Control": "no-store",
      });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonRes({ error: "malformed_json" }, 400, {
      "Cache-Control": "no-store",
    });
  }

  if (body.type === "knowledge_check") {
    const qid =
      typeof body.question_id === "string" ? body.question_id.trim() : "";
    const answer =
      typeof body.answer === "string" ? body.answer.trim().toLowerCase() : "";
    const entry = KNOWLEDGE_CHECKS[qid];
    if (!entry) {
      return jsonRes(
        {
          error: "unknown_question_id",
          valid_ids: Object.keys(KNOWLEDGE_CHECKS),
        },
        400,
        { "Cache-Control": "no-store" }
      );
    }
    const verified = answer === entry.answer;
    return jsonRes(
      {
        verified,
        status: verified ? "PASS" : "FAIL",
        question_id: qid,
        explanation: entry.explanation,
        verification_scope: "stateless_self_check",
        independent_verification: false,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  if (body.type === "sha256_verify") {
    const payload = typeof body.payload === "string" ? body.payload : null;
    const expectedRaw =
      typeof body.expected_sha256 === "string"
        ? body.expected_sha256.trim().toLowerCase()
        : "";
    if (payload === null) {
      return jsonRes({ error: "missing_payload_string" }, 400, {
        "Cache-Control": "no-store",
      });
    }
    if (!HEX_64_RE.test(expectedRaw)) {
      return jsonRes(
        {
          error: "invalid_expected_sha256",
          hint: "Must be 64 hexadecimal characters.",
        },
        400,
        { "Cache-Control": "no-store" }
      );
    }
    const actual = await sha256Hex(payload);
    const verified = actual === expectedRaw;
    return jsonRes(
      {
        verified,
        status: verified ? "PASS" : "FAIL",
        actual_sha256: actual,
        expected_sha256: expectedRaw,
        verification_scope: "stateless_self_check",
        independent_verification: false,
        integrity_vs_rights_notice: INTEGRITY_VS_RIGHTS_NOTICE,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  return jsonRes(
    {
      error: "unsupported_type",
      valid_types: ["knowledge_check", "sha256_verify"],
    },
    400,
    { "Cache-Control": "no-store" }
  );
}

export async function tryHandleTrainingRoutes(
  request: Request, env?: MlDsa87Env, revokedKeyIds: readonly string[] = []
): Promise<Response | null> {
  const url = new URL(request.url);
  const p = url.pathname;
  const method = request.method.toUpperCase();

  if (p === "/academy" || p === "/academy/") {
    return Response.redirect(new URL("/training", url.origin).href, 301);
  }

  if (p === "/api/training/verify-exercise") {
    return handleVerifyExercise(request);
  }

  if (p === "/api/training/catalog" || p === "/api/training/catalog/") {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (method !== "GET" && method !== "HEAD") {
      return jsonRes({ error: "method_not_allowed" }, 405, {
        Allow: "GET, HEAD, OPTIONS",
      });
    }
    return jsonRes(
      buildCatalogPayload(env, revokedKeyIds),
      200,
      { "Cache-Control": "public, max-age=300" },
      method
    );
  }

  const apiTrackMatch = p.match(/^\/api\/training\/tracks\/([a-z0-9-]+)\/?$/);
  if (apiTrackMatch) {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (method !== "GET" && method !== "HEAD") {
      return jsonRes({ error: "method_not_allowed" }, 405, {
        Allow: "GET, HEAD, OPTIONS",
      });
    }
    const track = TRAINING_TRACKS.find(t => t.slug === apiTrackMatch[1]);
    if (!track) {
      return jsonRes(
        { error: "track_not_found", slug: apiTrackMatch[1] },
        404,
        {},
        method
      );
    }
    return jsonRes(
      {
        track,
        independent_verification: false,
        required_notice: REQUIRED_NOTICE,
      },
      200,
      { "Cache-Control": "public, max-age=300" },
      method
    );
  }

  if (p === "/training" || p === "/training/") {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (method !== "GET" && method !== "HEAD") {
      return htmlRes(
        pageShell("Method Not Allowed", "<h1>405 Method Not Allowed</h1>"),
        405
      );
    }
    return htmlRes(renderHubHtml(), 200, method);
  }

  if (p === "/training/labs" || p === "/training/labs/") {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (method !== "GET" && method !== "HEAD") {
      return htmlRes(
        pageShell("Method Not Allowed", "<h1>405 Method Not Allowed</h1>"),
        405
      );
    }
    return htmlRes(renderLabsHtml(), 200, method);
  }

  const trackMatch = p.match(/^\/training\/tracks\/([a-z0-9-]+)\/?$/);
  if (trackMatch) {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (method !== "GET" && method !== "HEAD") {
      return htmlRes(
        pageShell("Method Not Allowed", "<h1>405 Method Not Allowed</h1>"),
        405
      );
    }
    const track = TRAINING_TRACKS.find(t => t.slug === trackMatch[1]);
    if (!track) {
      return htmlRes(
        pageShell(
          "Track Not Found",
          '<h1>404 Track Not Found</h1><p><a href="/training">Back to Training Hub</a></p>'
        ),
        404,
        method
      );
    }
    return htmlRes(renderTrackHtml(track), 200, method);
  }

  return null;
}
