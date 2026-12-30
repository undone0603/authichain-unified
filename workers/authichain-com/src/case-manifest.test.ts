// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { tryHandleX402, type X402Options } from "./x402-routes";
import {
  analyzeCase,
  CASE_LIMITS,
  CASE_MANIFEST_LIMITATIONS,
  CASE_MANIFEST_PATH,
  parseCaseManifestRequest,
  type CaseInput,
} from "./case-manifest";
import { rfc7638Thumbprint } from "./x402-receipt";
import { renderLlmsTxt } from "./llms-txt";
import { retentionExtension } from "./x402-retain";
import {
  PRODUCT_LEDGER_PRICES_USD,
  SIGNAL_LEDGER_NAMES,
  spendAtomicFromRows,
} from "../../../src/lib/x402-tiers";

// ------------------------------------------------------------- fixtures

const PAY_TO = "0xabc0000000000000000000000000000000000001";
const PAYER = "0x1234567890abcdef1234567890abcdef12345678";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const H = (c: string) => c.repeat(64);

function kvStub() {
  const m = new Map<string, string>();
  return {
    m,
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
}

let nonce = 0;
function proof(amount = "500000"): string {
  nonce += 1;
  return Buffer.from(
    JSON.stringify({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount,
      nonce: `0x${(nonce + 1000).toString(16).padStart(64, "0")}`,
      validBefore: String(Math.floor(Date.now() / 1000) + 600),
    })
  ).toString("base64");
}

function req(
  body: unknown,
  o: {
    paid?: boolean | string;
    query?: string;
    method?: string;
    path?: string;
    raw?: string;
    headers?: Record<string, string>;
  } = {}
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(o.headers ?? {}),
  };
  if (o.paid)
    headers["x-payment"] = typeof o.paid === "string" ? o.paid : proof();
  const method = o.method ?? "POST";
  return new Request(
    `https://authichain.com${o.path ?? CASE_MANIFEST_PATH}${o.query ?? ""}`,
    {
      method,
      headers,
      ...(method === "GET" || method === "HEAD"
        ? {}
        : { body: o.raw ?? JSON.stringify(body) }),
    }
  );
}

function supabase() {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({
      method,
      url,
      body: init?.body ? String(init.body) : undefined,
    });
    if (url.includes("automation_logs") && method === "POST") {
      return new Response(null, { status: 201 });
    }
    if (url.includes("automation_logs")) return new Response("[]");
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

let signingEnv: Record<string, string>;
let jwks: { keys: Array<Record<string, string>> };

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const priv = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey
  )) as JsonWebKey;
  const kid = await rfc7638Thumbprint(priv.x!);
  signingEnv = {
    RECEIPT_SIGNING_KEY: JSON.stringify(priv),
    RECEIPT_SIGNING_KID: kid,
    RECEIPT_JWKS_URL: "https://authichain.com/.well-known/jwks.json",
  };
  jwks = {
    keys: [
      { kty: "OKP", crv: "Ed25519", x: priv.x!, kid, use: "sig", alg: "EdDSA" },
    ],
  };
});

afterEach(() => {
  delete process.env.X402_FACILITATOR_URL;
  delete process.env.X402_PAY_TO;
  delete process.env.X402_NETWORK;
});

function harness(extra: Partial<X402Options> = {}) {
  const sb = supabase();
  const replay = kvStub();
  const opts: X402Options = {
    fetchImpl: sb.fetchImpl,
    replayStore: replay,
    idempotencyStore: replay,
    witness: { store: null },
    caseManifest: {},
    ...extra,
  };
  const env = {
    X402_PAY_TO: PAY_TO,
    X402_NETWORK: "base",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-test",
    ...signingEnv,
  };
  return { env, opts, sb, replay };
}

function b64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

async function verifyJws(
  jws: string
): Promise<{ ok: boolean; payload: Record<string, unknown> }> {
  const [h, p, s] = jws.split(".");
  const header = JSON.parse(b64url(h).toString("utf8"));
  expect(header.alg).toBe("EdDSA");
  const jwk = jwks.keys.find(k => k.kid === header.kid);
  if (!jwk) return { ok: false, payload: {} };
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
    { name: "Ed25519" },
    false,
    ["verify"]
  );
  const ok = await crypto.subtle.verify(
    { name: "Ed25519" },
    key,
    new Uint8Array(b64url(s)),
    new TextEncoder().encode(`${h}.${p}`)
  );
  return { ok, payload: JSON.parse(b64url(p).toString("utf8")) };
}

function parsed(body: unknown): CaseInput {
  const r = parseCaseManifestRequest(JSON.stringify(body));
  if (!r.ok) throw new Error(JSON.stringify(r.refusal));
  return r.input;
}

const CLEAN = {
  case_id: "c-1",
  files: [
    { name: "invoice.pdf", sha256: H("a"), size: 10, date: "2026-03-02" },
    { name: "photo.jpg", sha256: H("b"), date: "2026-03-05T10:00:00Z" },
  ],
  events: [
    { date: "2026-03-06", description: "Photo sent", file_ref: "photo.jpg" },
    {
      date: "2026-03-02",
      description: "Invoice issued",
      file_ref: "invoice.pdf",
    },
  ],
  claims: [{ text: "Ordered in March", file_refs: ["invoice.pdf", H("b")] }],
};

// ------------------------------------------------------------- analysis

describe("Case Manifest analysis", () => {
  it("a consistent case has no exceptions and SUPPORTED claims", () => {
    const a = analyzeCase(parsed(CLEAN));
    expect(a.exceptions.conflicts).toEqual([]);
    expect(a.exceptions.gaps).toEqual([]);
    expect(a.claims[0].status).toBe("SUPPORTED");
    expect(a.chronology.map(e => e.event_index)).toEqual([1, 0]);
    expect(a.chronology[0].supporting_files).toEqual([
      { name: "invoice.pdf", sha256: H("a") },
    ]);
    expect(a.manifest.files.map(f => f.name)).toEqual([
      "invoice.pdf",
      "photo.jpg",
    ]);
    expect(a.manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.limitations).toEqual(CASE_MANIFEST_LIMITATIONS);
    expect(a.limitations.scope).toBe(
      "documentary consistency check of caller-supplied hashes and metadata only; AuthiChain never sees file contents; not a certification, legal advice, or security audit"
    );
  });

  it("conflict: same name with different hashes (and the claim citing it is INCONCLUSIVE)", () => {
    const a = analyzeCase(
      parsed({
        files: [
          { name: "contract.pdf", sha256: H("1") },
          { name: "contract.pdf", sha256: H("2") },
        ],
        claims: [{ text: "Signed", file_refs: ["contract.pdf"] }],
      })
    );
    const c = a.exceptions.conflicts.filter(
      x => x.type === "SAME_NAME_DIFFERENT_HASH"
    );
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({
      name: "contract.pdf",
      hashes: [H("1"), H("2")],
    });
    expect(a.claims[0].status).toBe("INCONCLUSIVE");
    expect(a.claims[0].reasons).toEqual(
      expect.arrayContaining(["citation_ambiguous", "cited_file_in_conflict"])
    );
  });

  it("conflict: the same hash under different names", () => {
    const a = analyzeCase(
      parsed({
        files: [
          { name: "a.pdf", sha256: H("c") },
          { name: "b.pdf", sha256: H("C") },
        ],
        events: [{ date: "2026-01-01", description: "x", file_ref: "a.pdf" }],
      })
    );
    const c = a.exceptions.conflicts.filter(
      x => x.type === "SAME_HASH_DIFFERENT_NAMES"
    );
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ sha256: H("c"), names: ["a.pdf", "b.pdf"] });
  });

  it("conflict: an event dated before its file's date (day precision for date-only)", () => {
    const a = analyzeCase(
      parsed({
        files: [
          { name: "log.txt", sha256: H("d"), date: "2026-05-10T08:00:00Z" },
        ],
        events: [
          { date: "2026-05-09", description: "early", file_ref: "log.txt" },
          { date: "2026-05-10", description: "same day", file_ref: "log.txt" },
          {
            date: "2026-05-10T07:59:00Z",
            description: "a minute early",
            file_ref: "log.txt",
          },
        ],
      })
    );
    const c = a.exceptions.conflicts.filter(
      x => x.type === "EVENT_PREDATES_FILE"
    );
    expect(c.map(x => x.event_index)).toEqual([0, 2]);
    expect(c[0].file).toEqual({
      name: "log.txt",
      sha256: H("d"),
      date: "2026-05-10T08:00:00Z",
    });
  });

  it("conflict: a claim citing a missing file; UNSUPPORTED when nothing resolves, INCONCLUSIVE when some does", () => {
    const a = analyzeCase(
      parsed({
        files: [{ name: "a.pdf", sha256: H("a") }],
        claims: [
          { text: "only missing", file_refs: ["ghost.pdf"] },
          { text: "partly", file_refs: ["a.pdf", "ghost2.pdf"] },
        ],
      })
    );
    const c = a.exceptions.conflicts.filter(
      x => x.type === "CLAIM_CITES_MISSING_FILE"
    );
    expect(c.map(x => [x.claim_index, x.missing_ref])).toEqual([
      [0, "ghost.pdf"],
      [1, "ghost2.pdf"],
    ]);
    expect(a.claims.map(x => x.status)).toEqual([
      "UNSUPPORTED",
      "INCONCLUSIVE",
    ]);
    expect(
      a.exceptions.gaps.filter(g => g.type === "CLAIM_UNSUPPORTED")
    ).toHaveLength(1);
  });

  it("gaps: claims and events with no supporting file, and files nothing references", () => {
    const a = analyzeCase(
      parsed({
        files: [
          { name: "used.pdf", sha256: H("e") },
          { name: "orphan.pdf", sha256: H("f") },
        ],
        events: [
          { date: "2026-02-01", description: "no ref" },
          { date: "2026-02-02", description: "bad ref", file_ref: "nope.pdf" },
          { date: "2026-02-03", description: "ok", file_ref: ["used.pdf"] },
        ],
        claims: [{ text: "bare claim", file_refs: [] }],
      })
    );
    const types = a.exceptions.gaps.map(g => g.type);
    expect(types).toEqual([
      "CLAIM_UNSUPPORTED",
      "EVENT_UNSUPPORTED",
      "EVENT_UNSUPPORTED",
      "FILE_UNREFERENCED",
    ]);
    expect(a.exceptions.gaps[2].unresolved_refs).toEqual(["nope.pdf"]);
    expect(a.exceptions.gaps[3].file).toEqual({
      name: "orphan.pdf",
      sha256: H("f"),
    });
    expect(a.claims[0].status).toBe("UNSUPPORTED");
    expect(a.claims[0].reasons).toEqual(["no_file_cited"]);
    // Gaps are never conflicts.
    expect(a.exceptions.conflicts).toEqual([]);
    expect(a.exceptions.gaps.map(g => g.id)).toEqual([
      "G-001",
      "G-002",
      "G-003",
      "G-004",
    ]);
  });

  it("is deterministic: file order, hash case and duplicate entries do not change the manifest hash", () => {
    const a = analyzeCase(parsed(CLEAN));
    const shuffled = {
      ...CLEAN,
      files: [
        { ...CLEAN.files[1], sha256: H("B") },
        CLEAN.files[0],
        CLEAN.files[0],
      ],
    };
    const b = analyzeCase(parsed(shuffled));
    expect(b.manifest.sha256).toBe(a.manifest.sha256);
    expect(b.manifest.duplicate_entries_collapsed).toBe(1);
    expect(analyzeCase(parsed(CLEAN))).toEqual(a);
    expect(analyzeCase(parsed(CLEAN)).analysis_sha256).toBe(a.analysis_sha256);
    // Any change to the file list changes the hash.
    const changed = analyzeCase(
      parsed({
        ...CLEAN,
        files: [{ ...CLEAN.files[0], size: 11 }, CLEAN.files[1]],
      })
    );
    expect(changed.manifest.sha256).not.toBe(a.manifest.sha256);
    const otherCase = analyzeCase(parsed({ ...CLEAN, case_id: "c-2" }));
    expect(otherCase.manifest.sha256).not.toBe(a.manifest.sha256);
  });
});

// ------------------------------------------------------------- limits

describe("Case Manifest input limits", () => {
  const file = (i: number) => ({
    name: `f${i}.bin`,
    sha256: i.toString(16).padStart(64, "0"),
  });

  it("accepts exactly 200 files and 500 events", () => {
    const body = {
      files: Array.from({ length: CASE_LIMITS.maxFiles }, (_, i) => file(i)),
      events: Array.from({ length: CASE_LIMITS.maxEvents }, (_, i) => ({
        date: "2026-01-01",
        description: `e${i}`,
      })),
    };
    expect(JSON.stringify(body).length).toBeLessThan(CASE_LIMITS.maxBodyBytes);
    expect(parseCaseManifestRequest(JSON.stringify(body)).ok).toBe(true);
  });

  it.each([
    ["files", { files: Array.from({ length: 201 }, (_, i) => file(i)) }],
    [
      "events",
      {
        files: [file(1)],
        events: Array.from({ length: 501 }, () => ({
          date: "2026-01-01",
          description: "e",
        })),
      },
    ],
    [
      "claims",
      {
        files: [file(1)],
        claims: Array.from({ length: 201 }, () => ({
          text: "c",
          file_refs: [],
        })),
      },
    ],
  ])("over the %s limit is 413 case_limits_exceeded", (field, body) => {
    const r = parseCaseManifestRequest(JSON.stringify(body));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.status).toBe(413);
    expect(r.refusal.body).toMatchObject({
      error: "case_limits_exceeded",
      field,
      settled: false,
    });
  });

  it("a body over 256 KB is 413 case_body_too_large", () => {
    const raw = JSON.stringify({
      files: [file(1)],
      case_id: "x",
      pad: "y".repeat(CASE_LIMITS.maxBodyBytes),
    });
    const r = parseCaseManifestRequest(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refusal.status).toBe(413);
      expect(r.refusal.body.error).toBe("case_body_too_large");
    }
  });

  it.each([
    ["not json", "{"],
    ["no files", JSON.stringify({})],
    ["empty files", JSON.stringify({ files: [] })],
    ["bad sha256", JSON.stringify({ files: [{ name: "a", sha256: "abc" }] })],
    [
      "bad date",
      JSON.stringify({
        files: [{ name: "a", sha256: H("a"), date: "2026-02-30" }],
      }),
    ],
    [
      "date without zone",
      JSON.stringify({
        files: [{ name: "a", sha256: H("a"), date: "2026-02-03T10:00:00" }],
      }),
    ],
    [
      "negative size",
      JSON.stringify({ files: [{ name: "a", sha256: H("a"), size: -1 }] }),
    ],
    [
      "claim without file_refs",
      JSON.stringify({
        files: [{ name: "a", sha256: H("a") }],
        claims: [{ text: "t" }],
      }),
    ],
    [
      "event without date",
      JSON.stringify({
        files: [{ name: "a", sha256: H("a") }],
        events: [{ description: "d" }],
      }),
    ],
    [
      "control chars",
      JSON.stringify({ files: [{ name: "a\u0000b", sha256: H("a") }] }),
    ],
  ])("%s is 400 case_input_invalid", (_label, raw) => {
    const r = parseCaseManifestRequest(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refusal.status).toBe(400);
      expect(r.refusal.body.error).toBe("case_input_invalid");
    }
  });
});

// ------------------------------------------------------------- HTTP

describe("Case Manifest over x402", () => {
  async function quote(r: Request, h = harness()) {
    const res = await tryHandleX402(r, h.env, undefined, h.opts);
    return res!;
  }

  it.each([
    ["an empty body", undefined, ""],
    ["a probe body {}", {}, undefined],
    ["a crawler sample", { sealId: "demo" }, undefined],
    ["an invalid body", { files: "nope" }, undefined],
    ["a valid body", CLEAN, undefined],
  ])(
    "unpaid with %s is the plain 402 at 500000 atomic on Base",
    async (_l, body, raw) => {
      const h = harness();
      const res = await quote(req(body, { raw }), h);
      expect(res.status).toBe(402);
      const j = (await res.json()) as {
        x402Version: number;
        resource: { url: string; description: string };
        accepts: Array<Record<string, unknown>>;
        extensions: { bazaar: { info: { input: { body: unknown } } } };
      };
      expect(j.x402Version).toBe(2);
      expect(j.accepts[0]).toMatchObject({
        scheme: "exact",
        amount: "500000",
        network: "eip155:8453",
        asset: USDC,
        payTo: PAY_TO,
      });
      expect(j.resource.url).toBe(
        `https://authichain.com${CASE_MANIFEST_PATH}`
      );
      expect(j.resource.description).toMatch(/Case Manifest/);
      expect(j.extensions.bazaar.info.input.body).toMatchObject({
        files: expect.any(Array),
      });
      expect(res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
      expect(
        (j.accepts[0] as { extra?: { facilitator?: string } }).extra
          ?.facilitator
      ).toBe("https://facilitator.payai.network");
      // Nothing was read or written in the spend ledger.
      expect(h.sb.calls).toEqual([]);
    }
  );

  it("keeps the 402 header block small enough for Node fetch (16 KiB undici cap)", async () => {
    const res = await quote(req({}));
    expect(res.status).toBe(402);
    let total = 0;
    res.headers.forEach((v, k) => {
      total += k.length + v.length + 4;
    });
    expect(total).toBeLessThan(8 * 1024);
    const header = JSON.parse(
      Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString(
        "utf8"
      )
    ) as {
      x402Version: number;
      accepts: Array<
        Record<string, unknown> & { extra?: Record<string, unknown> }
      >;
      extensions?: unknown;
    };
    expect(header.x402Version).toBe(2);
    expect(header.accepts[0]).toMatchObject({
      amount: "500000",
      network: "eip155:8453",
      payTo: PAY_TO,
      asset: USDC,
    });
    expect(header.accepts[0].outputSchema).toBeUndefined();
    // Only the small retention add-on extension rides in the header.
    // Header: retention entry unchanged plus a bounded bazaar (input at least).
    const { bazaar: headerBazaar, ...headerOthers } = header.extensions;
    expect(headerOthers).toEqual(retentionExtension());
    expect(headerBazaar.info.input.method).toBe("POST");
    expect(header.accepts[0].extra?.facilitator).toBe(
      "https://facilitator.payai.network"
    );
    // The JSON body carries the full bazaar schema + info without duplicating outputSchema.
    const body = (await res.json()) as {
      accepts: Array<{ outputSchema?: unknown }>;
      extensions: { bazaar: { info?: unknown; schema?: unknown } };
    };
    expect(body.accepts[0].outputSchema).toBeUndefined();
    expect(body.extensions.bazaar.info).toBeTruthy();
    expect(body.extensions.bazaar.schema).toBeTruthy();
  });

  it("GET and HEAD are the 402 quote too", async () => {
    const g = await quote(req(undefined, { method: "GET" }));
    expect(g.status).toBe(402);
    const head = await quote(req(undefined, { method: "HEAD" }));
    expect(head.status).toBe(402);
    expect(await head.text()).toBe("");
  });

  it("agent-verify keeps its own 402 at 50000", async () => {
    const res = await quote(req({}, { path: "/api/v1/agent-verify" }));
    expect(res.status).toBe(402);
    const j = (await res.json()) as { accepts: Array<{ amount: string }> };
    expect(j.accepts[0].amount).toBe("50000");
  });

  it("dry_run validates for free: no settlement, no signature, no ledger", async () => {
    const h = harness();
    const res = await quote(
      req(CLEAN, { query: "?dry_run=true", paid: true }),
      h
    );
    expect(res.status).toBe(200);
    const j = (await res.json()) as Record<string, unknown> & {
      counts: Record<string, number>;
      accepts: Array<{ amount: string }>;
      outputShape: Record<string, unknown>;
    };
    expect(j).toMatchObject({
      dryRun: true,
      charged: false,
      settled: false,
      valid: true,
      analysed: false,
      signed: false,
      stored: false,
      paymentProofIgnored: true,
    });
    expect(j.counts).toMatchObject({ files: 2, events: 2, claims: 1 });
    expect(j.accepts[0].amount).toBe("500000");
    expect(j).not.toHaveProperty("manifest");
    expect(j).not.toHaveProperty("exceptions");
    expect(j.outputShape).toHaveProperty("exceptions");
    expect(h.sb.calls).toEqual([]);
  });

  it("dry_run with invalid input is an RFC 9457 problem", async () => {
    const res = await quote(
      req({ files: [{ name: "a", sha256: "x" }] }, { query: "?dry_run=true" })
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toMatch(/problem\+json/);
    const j = (await res.json()) as Record<string, unknown>;
    expect(j).toMatchObject({
      error: "case_input_invalid",
      type: "https://authichain.com/problems/case_input_invalid",
      settled: false,
      field: "files[0].sha256",
    });
  });

  it("a paid call returns a manifest whose JWS verifies against the JWKS, and books one $0.50 ledger row", async () => {
    const h = harness();
    const res = await quote(req(CLEAN, { paid: true }), h);
    expect(res.status).toBe(200);
    expect(res.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    const j = (await res.json()) as Record<string, unknown> & {
      manifest: { sha256: string };
      analysis_sha256: string;
      settlement: Record<string, unknown>;
      receipt: { jws: string; kid: string; typ: string; id: string };
    };
    const expected = analyzeCase(parsed(CLEAN));
    expect(j.manifest.sha256).toBe(expected.manifest.sha256);
    expect(j.analysis_sha256).toBe(expected.analysis_sha256);
    expect(j.settlement).toMatchObject({
      payer: PAYER,
      amountAtomic: "500000",
    });
    expect(j.receipt.id).toMatch(/^cm_[0-9a-f]{32}$/);
    expect(j.receipt.kid).toBe(signingEnv.RECEIPT_SIGNING_KID);
    const v = await verifyJws(j.receipt.jws);
    expect(v.ok).toBe(true);
    expect(v.payload).toMatchObject({
      iss: "https://authichain.com",
      jti: j.receipt.id,
      type: "authichain.case-manifest",
      analysis_sha256: expected.analysis_sha256,
      limitations: CASE_MANIFEST_LIMITATIONS,
    });
    expect((v.payload.manifest as { sha256: string }).sha256).toBe(
      expected.manifest.sha256
    );
    // Tampering breaks the signature.
    const [hh, , ss] = j.receipt.jws.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...v.payload, analysis_sha256: "0".repeat(64) })
    ).toString("base64url");
    expect((await verifyJws(`${hh}.${forged}.${ss}`)).ok).toBe(false);
    const rows = h.sb.calls.filter(
      c => c.method === "POST" && c.url.includes("automation_logs")
    );
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].body!).workflow_name).toBe(
      "x402_spend_case_manifest"
    );
  });

  it("an underpaid proof (agent-verify price) is a 402, not settled", async () => {
    const h = harness();
    const res = await quote(req(CLEAN, { paid: proof("50000") }), h);
    expect(res.status).toBe(402);
    const j = (await res.json()) as { error: string };
    expect(j.error).toBe("underpaid");
    expect(h.sb.calls.filter(c => c.method === "POST")).toEqual([]);
  });

  it("a paid call with invalid input is refused before settlement and not charged", async () => {
    const h = harness();
    const res = await quote(
      req(
        {
          files: Array.from({ length: 201 }, (_, i) => ({
            name: `${i}`,
            sha256: H("a"),
          })),
        },
        { paid: true }
      ),
      h
    );
    expect(res.status).toBe(413);
    const j = (await res.json()) as Record<string, unknown>;
    expect(j).toMatchObject({ error: "case_limits_exceeded", settled: false });
    expect(h.sb.calls.filter(c => c.method === "POST")).toEqual([]);
    expect(h.replay.m.size).toBe(0);
  });

  it("fails closed (503, not settled) when receipts cannot be signed", async () => {
    const h = harness({ caseManifest: { signer: null } });
    const res = await quote(req(CLEAN, { paid: true }), h);
    expect(res.status).toBe(503);
    const j = (await res.json()) as Record<string, unknown>;
    expect(j).toMatchObject({
      error: "receipt_signing_not_configured",
      settled: false,
    });
    expect(h.sb.calls.filter(c => c.method === "POST")).toEqual([]);
  });

  it("a replayed payment proof is refused", async () => {
    const h = harness();
    const p = proof();
    const first = await quote(req(CLEAN, { paid: p }), h);
    expect(first.status).toBe(200);
    const again = await quote(req(CLEAN, { paid: p }), h);
    expect(again.status).not.toBe(200);
  });

  it("Idempotency-Key replays the first answer instead of a second settlement", async () => {
    const h = harness();
    const p = proof();
    const make = () =>
      req(CLEAN, { paid: p, headers: { "Idempotency-Key": "case-1" } });
    const a = await quote(make(), h);
    expect(a.status).toBe(200);
    const b = await quote(make(), h);
    expect(b.status).toBe(200);
    expect(b.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await b.json()).toEqual(await a.json());
    const rows = h.sb.calls.filter(
      c => c.method === "POST" && c.url.includes("automation_logs")
    );
    expect(rows).toHaveLength(1);
  });
});

// ------------------------------------------------------------- discovery

describe("Case Manifest discovery", () => {
  async function getJson(path: string, h = harness()) {
    const res = await tryHandleX402(
      new Request(`https://authichain.com${path}`),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(200);
    return (await res!.json()) as Record<string, unknown>;
  }

  it("the catalog entry matches the live 402 listing on every well-known path", async () => {
    const h = harness();
    const unpaid = await tryHandleX402(req({}), h.env, undefined, h.opts);
    const listing = (await unpaid!.json()) as {
      accepts: Array<Record<string, unknown>>;
      resource: { url: string };
    };
    for (const path of [
      "/api/x402/catalog",
      "/.well-known/x402",
      "/.well-known/x402.json",
    ]) {
      const cat = (await getJson(path, h)) as {
        endpoints: Array<
          Record<string, unknown> & { accepts?: Array<Record<string, unknown>> }
        >;
      };
      const entry = cat.endpoints.find(
        e => e.path === CASE_MANIFEST_PATH && e.method === "POST"
      )!;
      expect(entry).toBeTruthy();
      expect(entry).toMatchObject({
        paid: true,
        priceUsd: 0.5,
        priceAtomic: "500000",
        unpaidStatus: 402,
        resource: listing.resource.url,
      });
      for (const k of ["scheme", "network", "payTo", "asset", "amount"]) {
        expect(entry.accepts![0][k]).toBe(listing.accepts[0][k]);
      }
      // Drift Witness / agent-verify entries are untouched.
      const verify = cat.endpoints.find(
        e => e.path === "/api/v1/agent-verify" && e.method === "POST"
      )!;
      expect(verify.priceAtomic).toBe("50000");
    }
  });

  it("is in the listing pack, openapi, agent card and llms.txt", async () => {
    const listing = (await getJson("/api/x402/listing")) as {
      additionalPaidRoutes: Array<Record<string, unknown>>;
      priceAtomic: string;
    };
    expect(listing.priceAtomic).toBe("50000");
    expect(listing.additionalPaidRoutes[0]).toMatchObject({
      route: `https://authichain.com${CASE_MANIFEST_PATH}`,
      priceAtomic: "500000",
    });
    const openapi = (await getJson("/openapi.json")) as {
      paths: Record<string, { post: Record<string, unknown> }>;
      components: { schemas: Record<string, unknown> };
    };
    const op = openapi.paths[CASE_MANIFEST_PATH].post;
    expect(op["x-payment-info"]).toEqual({
      protocols: [{ x402: {} }],
      price: { mode: "fixed", currency: "USD", amount: "0.5" },
    });
    expect(openapi.components.schemas.CaseManifest).toBeTruthy();
    expect(openapi.components.schemas.DriftObservation).toBeTruthy();
    const card = (await getJson("/.well-known/agent-card.json")) as {
      skills: Array<{ id: string }>;
    };
    expect(card.skills.map(s => s.id)).toEqual(
      expect.arrayContaining(["case-manifest", "drift-witness"])
    );
    expect(renderLlmsTxt()).toContain(
      "POST https://authichain.com/api/v1/case-manifest ($0.50 USDC on Base, 500000 atomic"
    );
  });

  it("the shared spend cap prices case-manifest rows at $0.50", () => {
    expect(SIGNAL_LEDGER_NAMES).toContain("x402_spend_case_manifest");
    expect(PRODUCT_LEDGER_PRICES_USD.x402_spend_case_manifest).toBe(0.5);
    expect(
      spendAtomicFromRows(
        [
          { workflow_name: "x402_spend_case_manifest" },
          { workflow_name: "x402_spend" },
        ],
        0.05
      )
    ).toBe(550000n);
  });
});
