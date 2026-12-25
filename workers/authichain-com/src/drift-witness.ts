/**
 * Drift Witness: the "reason to return" for paid agent-verify.
 *
 * POST /api/v1/agent-verify (and POST /api/x402) still answer {sealId}
 * exactly as before. They also accept:
 *
 *   {"url": "https://..."}            fetched server-side and sha256-hashed
 *   {"sha256": "<64 hex>", "label"?}  a hash the agent computed itself
 *
 * Each paid call records one observation keyed by the normalized URL (or by
 * the hash) in authichain-db (D1 binding DB, tables drift_*; migration
 * 0004_drift_witness.sql) and returns an Ed25519-signed observation receipt
 * (same RECEIPT_SIGNING_KEY / kid / JWKS as POST /api/x402/receipt). A repeat
 * call answers "did this change since my agent, or anyone, last checked, and
 * since when has this exact content existed?".
 *
 * GET /api/v1/agent-verify/receipt/{id} is free: anyone can fetch a stored
 * receipt and check its JWS against https://authichain.com/.well-known/jwks.json.
 *
 * Fetch safety (SSRF): https only, port 443 only, no credentials in the URL,
 * no private / loopback / link-local / reserved hosts (literal or resolved
 * over DNS-over-HTTPS, re-checked on every redirect), at most 3 redirects,
 * 10 s total timeout, body capped at 5 MB. Every refusal happens BEFORE
 * settlement, so a refused call is never charged.
 *
 * What a receipt does not say: see WITNESS_UNKNOWNS.
 */
import { createHash } from "node:crypto";
import { coerceSealBody, listedSealId } from "../../../src/lib/agent-verify";
import type { PaidSettlementBlock } from "../../../src/lib/paid-seal-verify";
import type { X402BazaarExtension } from "../../../src/lib/x402";
import {
  loadReceiptSigner,
  RECEIPT_TYP,
  type ReceiptEnv,
  type ReceiptSigner,
} from "./x402-receipt";
import {
  liveTrustScreen,
  receiptTrustScreen,
  type ReceiptTrustScreen,
  type TrustScreenRunner,
} from "./erc8004-trust-screen";

// ------------------------------------------------------------- constants

export const WITNESS_VERSION = "drift-witness/0.1";
export const WITNESS_TYPE = "authichain.drift-witness.observation";
export const WITNESS_ISSUER = "https://authichain.com";
export const WITNESS_RECEIPT_PREFIX = "/api/v1/agent-verify/receipt/";
export const WITNESS_MAX_BYTES = 5 * 1024 * 1024;
export const WITNESS_TIMEOUT_MS = 10_000;
export const WITNESS_MAX_REDIRECTS = 3;
export const WITNESS_MAX_URL_LENGTH = 2048;
export const WITNESS_MAX_LABEL_LENGTH = 200;
export const WITNESS_USER_AGENT =
  "AuthiChain-DriftWitness/0.1 (+https://authichain.com/x402)";
export const WITNESS_VANTAGE = "cloudflare-worker:authichain-com";
export const WITNESS_EXAMPLE_URL = "https://example.com/";
export const WITNESS_DOH_URL = "https://cloudflare-dns.com/dns-query";

export const WITNESS_UNKNOWNS = [
  "content_truth_not_assessed",
  "publisher_identity_not_authenticated",
  "single_vantage_point",
] as const;

export const DRIFT_WITNESS_DESCRIPTION =
  'Drift Witness evidence for agents: POST {"url":"https://..."} (fetched server-side and sha256-hashed) or {"sha256":"<64 hex>"} and get an Ed25519-signed observation receipt with firstSeenAt, lastSeenAt, observationCount, changedSinceLastObservation and previousSha256, verifiable against https://authichain.com/.well-known/jwks.json. Repeat calls answer whether a doc, API, terms page, price list, model card or package file changed since your agent (or anyone) last checked. {"sealId":"<uuid>"} still returns the seal registry baseline. Explicit unknowns; not a truth verdict.';

export const DRIFT_WITNESS_TAGS = [
  "verification",
  "evidence",
  "change-detection",
  "monitoring",
  "provenance",
] as const;

const SHA256_RE = /^[0-9a-f]{64}$/;
const RECEIPT_ID_RE = /^dw_[0-9a-f]{32}$/;

// ----------------------------------------------------------- request shape

export type WitnessRefusal = {
  status: number;
  body: { error: string; detail: string; settled: false };
};

export type WitnessRequest =
  | { kind: "none" }
  | { kind: "url"; url: string; label: string | null }
  | { kind: "sha256"; sha256: string; label: string | null }
  | { kind: "invalid"; refusal: WitnessRefusal };

function refusal(
  status: number,
  error: string,
  detail: string
): WitnessRefusal {
  return {
    status,
    body: { error, detail: `${detail} No payment was taken.`, settled: false },
  };
}

/**
 * Classify a request body. A body that names a sealId is always the seal
 * path (unchanged). Otherwise `url` or `sha256` makes it a witness call.
 */
export function parseWitnessRequest(
  raw: Record<string, unknown>
): WitnessRequest {
  const body = coerceSealBody(raw);
  if (listedSealId(body)) return { kind: "none" };
  const hasUrl = body.url !== undefined && body.url !== null;
  const hasHash = body.sha256 !== undefined && body.sha256 !== null;
  if (!hasUrl && !hasHash) return { kind: "none" };
  if (hasUrl && hasHash) {
    return {
      kind: "invalid",
      refusal: refusal(
        400,
        "witness_input_conflict",
        "Send exactly one of url or sha256."
      ),
    };
  }
  let label: string | null = null;
  if (body.label !== undefined && body.label !== null) {
    const l = typeof body.label === "string" ? body.label.trim() : "";
    // Printable text only: control characters would make the receipt
    // ambiguous when shown to a human.
    if (
      !l ||
      l.length > WITNESS_MAX_LABEL_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(l)
    ) {
      return {
        kind: "invalid",
        refusal: refusal(
          400,
          "label_invalid",
          `label must be 1 to ${WITNESS_MAX_LABEL_LENGTH} printable characters.`
        ),
      };
    }
    label = l;
  }
  if (hasHash) {
    const h =
      typeof body.sha256 === "string" ? body.sha256.trim().toLowerCase() : "";
    if (!SHA256_RE.test(h)) {
      return {
        kind: "invalid",
        refusal: refusal(
          400,
          "sha256_invalid",
          "sha256 must be 64 hexadecimal characters."
        ),
      };
    }
    return { kind: "sha256", sha256: h, label };
  }
  if (typeof body.url !== "string") {
    return {
      kind: "invalid",
      refusal: refusal(400, "url_invalid", "url must be a string."),
    };
  }
  const checked = checkTargetUrl(body.url);
  if (!checked.ok) return { kind: "invalid", refusal: checked.refusal };
  return { kind: "url", url: checked.normalized, label };
}

// ----------------------------------------------------------- SSRF guards

function ipv4Parts(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every(n => n >= 0 && n <= 255) ? parts : null;
}

/** True for any IPv4 address that is not public unicast. */
export function isPrivateIPv4(host: string): boolean {
  const p = ipv4Parts(host);
  if (!p) return false;
  const [a, b, c] = p;
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expand an IPv6 literal (no brackets) to 8 numeric hextets. */
function ipv6Hextets(host: string): number[] | null {
  let h = host.toLowerCase();
  if (h.includes("%")) return null; // zone ids never reach a public host
  let tail: number[] = [];
  const v4 = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (v4) {
    const p = ipv4Parts(v4[1]);
    if (!p) return null;
    tail = [(p[0] << 8) | p[1], (p[2] << 8) | p[3]];
    h = h.slice(0, -v4[1].length);
    if (h.endsWith(":") && !h.endsWith("::")) h = h.slice(0, -1);
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) =>
    s
      ? s
          .split(":")
          .map(x => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN))
      : [];
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const known = head.length + rest.length + tail.length;
  if ([...head, ...rest].some(Number.isNaN)) return null;
  if (halves.length === 1 && known !== 8) return null;
  if (known > 8) return null;
  const zeros = halves.length === 2 ? new Array(8 - known).fill(0) : [];
  return [...head, ...zeros, ...rest, ...tail];
}

/** True for any IPv6 address that is not public unicast. */
export function isPrivateIPv6(host: string): boolean {
  const x = ipv6Hextets(host.replace(/^\[|\]$/g, ""));
  if (!x) return true; // unparseable literal: refuse
  const embedded4 = (hi: number, lo: number) =>
    `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (x.every(n => n === 0)) return true; // ::
  if (x.slice(0, 7).every(n => n === 0) && x[7] === 1) return true; // ::1
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (x.slice(0, 5).every(n => n === 0) && (x[5] === 0xffff || x[5] === 0)) {
    return isPrivateIPv4(embedded4(x[6], x[7])) || x[5] === 0;
  }
  // NAT64 64:ff9b::/96
  if (x[0] === 0x64 && x[1] === 0xff9b && x.slice(2, 6).every(n => n === 0)) {
    return isPrivateIPv4(embedded4(x[6], x[7]));
  }
  if (x[0] === 0x2002) return isPrivateIPv4(embedded4(x[1], x[2])); // 6to4
  if ((x[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((x[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((x[0] & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if ((x[0] & 0xff00) === 0xff00) return true; // multicast
  if (x[0] === 0x2001 && x[1] === 0x0db8) return true; // documentation
  if (x[0] === 0x0100 && x.slice(1, 4).every(n => n === 0)) return true; // discard
  return false;
}

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".lan",
  ".home",
  ".corp",
  ".home.arpa",
  ".in-addr.arpa",
  ".ip6.arpa",
  ".onion",
];

/** True when a hostname (as URL.hostname gives it) must never be fetched. */
export function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (!h) return true;
  if (h.startsWith("[")) return isPrivateIPv6(h);
  if (ipv4Parts(h)) return isPrivateIPv4(h);
  // WHATWG URL turns numeric hosts into dotted IPv4; anything numeric-looking
  // that is left over is not a public name.
  if (/^[0-9.]+$/.test(h) || /^0x/i.test(h)) return true;
  if (h === "localhost" || !h.includes(".")) return true;
  return BLOCKED_SUFFIXES.some(s => h.endsWith(s) || h === s.slice(1));
}

/** Normalized subject key for a URL: no fragment, default port, lower host. */
export function normalizeWitnessUrl(u: URL): string {
  const n = new URL(u.toString());
  n.hash = "";
  n.hostname = n.hostname.toLowerCase().replace(/\.$/, "");
  if (n.search === "?") n.search = "";
  return n.toString();
}

export function checkTargetUrl(
  value: string
):
  | { ok: true; url: URL; normalized: string }
  | { ok: false; refusal: WitnessRefusal } {
  const raw = value.trim();
  if (!raw || raw.length > WITNESS_MAX_URL_LENGTH) {
    return {
      ok: false,
      refusal: refusal(
        400,
        "url_invalid",
        `url must be an absolute https URL of at most ${WITNESS_MAX_URL_LENGTH} characters.`
      ),
    };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      ok: false,
      refusal: refusal(400, "url_invalid", "url is not an absolute URL."),
    };
  }
  if (url.protocol !== "https:") {
    return {
      ok: false,
      refusal: refusal(400, "url_not_https", "Only https URLs are fetched."),
    };
  }
  if (url.port !== "" && url.port !== "443") {
    return {
      ok: false,
      refusal: refusal(
        400,
        "url_port_not_allowed",
        "Only the standard https port (443) is fetched."
      ),
    };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      refusal: refusal(
        400,
        "url_host_not_allowed",
        "URLs with embedded credentials are not fetched."
      ),
    };
  }
  if (isBlockedHost(url.hostname)) {
    return {
      ok: false,
      refusal: refusal(
        400,
        "url_host_not_allowed",
        "Private, loopback, link-local and reserved hosts are not fetched."
      ),
    };
  }
  return { ok: true, url, normalized: normalizeWitnessUrl(url) };
}

/** Resolve a hostname to its A/AAAA addresses. Throws when DNS is unavailable. */
export type HostResolver = (hostname: string) => Promise<string[]>;

export function dohResolver(fetchImpl: typeof fetch = fetch): HostResolver {
  return async hostname => {
    const out: string[] = [];
    for (const type of ["A", "AAAA"]) {
      const res = await fetchImpl(
        `${WITNESS_DOH_URL}?name=${encodeURIComponent(hostname)}&type=${type}`,
        {
          headers: { Accept: "application/dns-json" },
          signal: AbortSignal.timeout(3000),
        }
      );
      if (!res.ok) throw new Error(`doh_http_${res.status}`);
      const body = (await res.json()) as {
        Status?: number;
        Answer?: Array<{ type?: number; data?: string }>;
      };
      for (const a of body.Answer ?? []) {
        if ((a.type === 1 || a.type === 28) && typeof a.data === "string") {
          out.push(a.data);
        }
      }
    }
    return out;
  };
}

async function hostRefusal(
  url: URL,
  resolve: HostResolver
): Promise<WitnessRefusal | null> {
  const h = url.hostname.replace(/\.$/, "");
  if (h.startsWith("[") || ipv4Parts(h)) return null; // literal, already checked
  let addrs: string[];
  try {
    addrs = await resolve(h);
  } catch {
    return {
      status: 503,
      body: {
        error: "witness_dns_unavailable",
        detail:
          "The host could not be checked against private address ranges, so it was not fetched. No payment was taken.",
        settled: false,
      },
    };
  }
  if (addrs.length === 0) {
    return refusal(
      400,
      "url_host_unresolvable",
      "The host has no A or AAAA record."
    );
  }
  const bad = addrs.some(a =>
    a.includes(":") ? isPrivateIPv6(a) : !ipv4Parts(a) || isPrivateIPv4(a)
  );
  return bad
    ? refusal(
        400,
        "url_host_not_allowed",
        "The host resolves to a private, loopback, link-local or reserved address."
      )
    : null;
}

// ------------------------------------------------------------------ fetch

export type WitnessFetchResult = {
  requestedUrl: string;
  finalUrl: string;
  httpStatus: number;
  contentType: string | null;
  contentLength: number | null;
  bytesHashed: number;
  sha256: string;
  redirects: number;
  fetchedAt: string;
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function fetchForWitness(
  target: string,
  opts: {
    fetchImpl?: typeof fetch;
    resolveHost?: HostResolver;
    now?: () => Date;
    timeoutMs?: number;
    maxBytes?: number;
  } = {}
): Promise<
  | { ok: true; result: WitnessFetchResult }
  | { ok: false; refusal: WitnessRefusal }
> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const resolveHost = opts.resolveHost ?? dohResolver();
  const maxBytes = opts.maxBytes ?? WITNESS_MAX_BYTES;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? WITNESS_TIMEOUT_MS);
  const timeout = (): { ok: false; refusal: WitnessRefusal } => ({
    ok: false,
    refusal: refusal(
      504,
      "witness_fetch_timeout",
      `The URL did not answer within ${Math.round((opts.timeoutMs ?? WITNESS_TIMEOUT_MS) / 1000)} s.`
    ),
  });
  let current = target;
  let redirects = 0;
  try {
    for (;;) {
      const checked = checkTargetUrl(current);
      if (!checked.ok) return { ok: false, refusal: checked.refusal };
      const dns = await hostRefusal(checked.url, resolveHost);
      if (dns) return { ok: false, refusal: dns };
      const res = await fetchImpl(checked.url.toString(), {
        method: "GET",
        redirect: "manual",
        signal,
        headers: { "User-Agent": WITNESS_USER_AGENT, Accept: "*/*" },
      });
      if (REDIRECT_STATUSES.has(res.status)) {
        const location = res.headers.get("Location");
        await res.body?.cancel().catch(() => undefined);
        if (!location) {
          return {
            ok: false,
            refusal: refusal(
              502,
              "witness_fetch_failed",
              "The URL redirected without a Location header."
            ),
          };
        }
        if (redirects >= WITNESS_MAX_REDIRECTS) {
          return {
            ok: false,
            refusal: refusal(
              502,
              "witness_too_many_redirects",
              `The URL redirected more than ${WITNESS_MAX_REDIRECTS} times.`
            ),
          };
        }
        redirects += 1;
        try {
          current = new URL(location, checked.url).toString();
        } catch {
          return {
            ok: false,
            refusal: refusal(
              502,
              "witness_fetch_failed",
              "The URL redirected to an invalid Location."
            ),
          };
        }
        continue;
      }
      const declared = res.headers.get("Content-Length");
      const contentLength =
        declared && /^\d+$/.test(declared) ? Number(declared) : null;
      if (contentLength !== null && contentLength > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, refusal: tooLarge(maxBytes) };
      }
      const hash = createHash("sha256");
      let size = 0;
      const reader = res.body?.getReader();
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, refusal: tooLarge(maxBytes) };
          }
          hash.update(value);
        }
      }
      return {
        ok: true,
        result: {
          requestedUrl: target,
          finalUrl: normalizeWitnessUrl(checked.url),
          httpStatus: res.status,
          contentType: res.headers.get("Content-Type"),
          contentLength,
          bytesHashed: size,
          sha256: hash.digest("hex"),
          redirects,
          fetchedAt: (opts.now?.() ?? new Date()).toISOString(),
        },
      };
    }
  } catch (err) {
    if (signal.aborted) return timeout();
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") return timeout();
    return {
      ok: false,
      refusal: refusal(
        502,
        "witness_fetch_failed",
        "The URL could not be fetched."
      ),
    };
  }
}

function tooLarge(maxBytes: number): WitnessRefusal {
  return refusal(
    413,
    "witness_body_too_large",
    `The response body is over ${maxBytes} bytes (5 MB). Hash it yourself and send {"sha256": ...}.`
  );
}

// ------------------------------------------------------------------ store

export type SubjectState = {
  firstSeenAt: string;
  lastSeenAt: string;
  observationCount: number;
  lastSha256: string;
  lastChangedAt: string;
};

export type ObservationRecord = {
  firstSeenAt: string;
  lastSeenAt: string;
  previousObservedAt: string | null;
  observationCount: number;
  previousSha256: string | null;
  lastChangedAt: string;
  contentFirstSeenAt: string;
};

export type StoredReceipt = {
  id: string;
  subjectKey: string;
  observedAt: string;
  payload: Record<string, unknown>;
  jws: string;
};

/** Observation storage. D1 in production; an in-memory twin for tests. */
export interface WitnessStore {
  read(
    subjectKey: string,
    sha256: string
  ): Promise<{
    subject: SubjectState | null;
    contentFirstSeenAt: string | null;
  }>;
  record(input: {
    subjectKey: string;
    kind: "url" | "sha256";
    subject: string;
    sha256: string;
    observedAt: string;
    label: string | null;
  }): Promise<ObservationRecord>;
  saveReceipt(r: StoredReceipt): Promise<void>;
  getReceipt(id: string): Promise<StoredReceipt | null>;
}

/** The subset of Cloudflare D1 this module uses. */
export type WitnessD1 = {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
      first?<T = Record<string, unknown>>(): Promise<T | null>;
    };
  };
};

/** Same DDL as migrations/0004_drift_witness.sql (idempotent). */
export const WITNESS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS drift_subjects (
  subject_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('url','sha256')),
  subject TEXT NOT NULL,
  label TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  prev_seen_at TEXT,
  observation_count INTEGER NOT NULL,
  last_sha256 TEXT NOT NULL CHECK (length(last_sha256) = 64),
  previous_sha256 TEXT,
  last_changed_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS drift_content (
  subject_key TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  observation_count INTEGER NOT NULL,
  PRIMARY KEY (subject_key, sha256)
)`,
  `CREATE TABLE IF NOT EXISTS drift_receipts (
  id TEXT PRIMARY KEY,
  subject_key TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  jws TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_drift_receipts_subject ON drift_receipts (subject_key, observed_at)`,
];

const schemaReady = new WeakSet<object>();

async function ensureSchema(db: WitnessD1): Promise<void> {
  if (schemaReady.has(db)) return;
  for (const sql of WITNESS_SCHEMA) await db.prepare(sql).bind().run();
  schemaReady.add(db);
}

async function first<T>(
  db: WitnessD1,
  sql: string,
  ...values: unknown[]
): Promise<T | null> {
  const stmt = db.prepare(sql).bind(...values);
  if (!stmt.first) throw new Error("d1_first_unsupported");
  return stmt.first<T>();
}

export function d1WitnessStore(db: WitnessD1): WitnessStore {
  return {
    async read(subjectKey, sha256) {
      await ensureSchema(db);
      const s = await first<Record<string, unknown>>(
        db,
        "SELECT first_seen_at, last_seen_at, observation_count, last_sha256, last_changed_at FROM drift_subjects WHERE subject_key = ?",
        subjectKey
      );
      const c = await first<Record<string, unknown>>(
        db,
        "SELECT first_seen_at FROM drift_content WHERE subject_key = ? AND sha256 = ?",
        subjectKey,
        sha256
      );
      return {
        subject: s
          ? {
              firstSeenAt: String(s.first_seen_at),
              lastSeenAt: String(s.last_seen_at),
              observationCount: Number(s.observation_count),
              lastSha256: String(s.last_sha256),
              lastChangedAt: String(s.last_changed_at),
            }
          : null,
        contentFirstSeenAt: c ? String(c.first_seen_at) : null,
      };
    },
    async record(input) {
      await ensureSchema(db);
      // One atomic UPSERT. In SQLite's DO UPDATE SET, bare column names are
      // the row's values BEFORE this update, so previous_sha256/prev_seen_at
      // capture the prior observation even under concurrent calls.
      const row = await first<Record<string, unknown>>(
        db,
        `INSERT INTO drift_subjects (subject_key, kind, subject, label, first_seen_at, last_seen_at, prev_seen_at, observation_count, last_sha256, previous_sha256, last_changed_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?5, NULL, 1, ?6, NULL, ?5)
ON CONFLICT(subject_key) DO UPDATE SET
  label = COALESCE(excluded.label, label),
  prev_seen_at = last_seen_at,
  last_seen_at = excluded.last_seen_at,
  observation_count = observation_count + 1,
  previous_sha256 = last_sha256,
  last_sha256 = excluded.last_sha256,
  last_changed_at = CASE WHEN last_sha256 <> excluded.last_sha256 THEN excluded.last_seen_at ELSE last_changed_at END
RETURNING first_seen_at, last_seen_at, prev_seen_at, observation_count, previous_sha256, last_changed_at`,
        input.subjectKey,
        input.kind,
        input.subject,
        input.label,
        input.observedAt,
        input.sha256
      );
      const content = await first<Record<string, unknown>>(
        db,
        `INSERT INTO drift_content (subject_key, sha256, first_seen_at, last_seen_at, observation_count)
VALUES (?1, ?2, ?3, ?3, 1)
ON CONFLICT(subject_key, sha256) DO UPDATE SET
  last_seen_at = excluded.last_seen_at,
  observation_count = observation_count + 1
RETURNING first_seen_at`,
        input.subjectKey,
        input.sha256,
        input.observedAt
      );
      if (!row || !content) throw new Error("drift_upsert_no_row");
      return {
        firstSeenAt: String(row.first_seen_at),
        lastSeenAt: String(row.last_seen_at),
        previousObservedAt:
          row.prev_seen_at == null ? null : String(row.prev_seen_at),
        observationCount: Number(row.observation_count),
        previousSha256:
          row.previous_sha256 == null ? null : String(row.previous_sha256),
        lastChangedAt: String(row.last_changed_at),
        contentFirstSeenAt: String(content.first_seen_at),
      };
    },
    async saveReceipt(r) {
      await ensureSchema(db);
      await db
        .prepare(
          "INSERT INTO drift_receipts (id, subject_key, observed_at, payload, jws) VALUES (?, ?, ?, ?, ?)"
        )
        .bind(
          r.id,
          r.subjectKey,
          r.observedAt,
          JSON.stringify(r.payload),
          r.jws
        )
        .run();
    },
    async getReceipt(id) {
      await ensureSchema(db);
      const row = await first<Record<string, unknown>>(
        db,
        "SELECT id, subject_key, observed_at, payload, jws FROM drift_receipts WHERE id = ?",
        id
      );
      if (!row) return null;
      return {
        id: String(row.id),
        subjectKey: String(row.subject_key),
        observedAt: String(row.observed_at),
        payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
        jws: String(row.jws),
      };
    },
  };
}

/** In-memory store with the same semantics as d1WitnessStore (tests, previews). */
export function memoryWitnessStore(): WitnessStore & {
  receipts: Map<string, StoredReceipt>;
} {
  const subjects = new Map<
    string,
    SubjectState & { prevSeenAt: string | null }
  >();
  const content = new Map<string, string>();
  const receipts = new Map<string, StoredReceipt>();
  return {
    receipts,
    async read(subjectKey, sha256) {
      const s = subjects.get(subjectKey);
      return {
        subject: s
          ? {
              firstSeenAt: s.firstSeenAt,
              lastSeenAt: s.lastSeenAt,
              observationCount: s.observationCount,
              lastSha256: s.lastSha256,
              lastChangedAt: s.lastChangedAt,
            }
          : null,
        contentFirstSeenAt: content.get(`${subjectKey} ${sha256}`) ?? null,
      };
    },
    async record(input) {
      const prev = subjects.get(input.subjectKey);
      const next = prev
        ? {
            firstSeenAt: prev.firstSeenAt,
            lastSeenAt: input.observedAt,
            prevSeenAt: prev.lastSeenAt,
            observationCount: prev.observationCount + 1,
            lastSha256: input.sha256,
            lastChangedAt:
              prev.lastSha256 !== input.sha256
                ? input.observedAt
                : prev.lastChangedAt,
          }
        : {
            firstSeenAt: input.observedAt,
            lastSeenAt: input.observedAt,
            prevSeenAt: null,
            observationCount: 1,
            lastSha256: input.sha256,
            lastChangedAt: input.observedAt,
          };
      subjects.set(input.subjectKey, next);
      const ck = `${input.subjectKey} ${input.sha256}`;
      if (!content.has(ck)) content.set(ck, input.observedAt);
      return {
        firstSeenAt: next.firstSeenAt,
        lastSeenAt: next.lastSeenAt,
        previousObservedAt: next.prevSeenAt,
        observationCount: next.observationCount,
        previousSha256: prev ? prev.lastSha256 : null,
        lastChangedAt: next.lastChangedAt,
        contentFirstSeenAt: content.get(ck)!,
      };
    },
    async saveReceipt(r) {
      receipts.set(r.id, r);
    },
    async getReceipt(id) {
      return receipts.get(id) ?? null;
    },
  };
}

// -------------------------------------------------------------- the call

export type WitnessEnv = ReceiptEnv & {
  DB?: WitnessD1;
  /** "off" drops the additive ERC-8004 trust_screen block from receipts. */
  ERC8004_TRUST_SCREEN?: string;
};

/** Test seams for the witness path. */
export type WitnessOptions = {
  store?: WitnessStore | null;
  fetchImpl?: typeof fetch;
  resolveHost?: HostResolver;
  signer?: ReceiptSigner | null;
  now?: () => Date;
  newId?: () => string;
  /**
   * ERC-8004 trust screen runner for the receipt's trust_screen block.
   * Production passes no WitnessOptions and gets the live Arc screen;
   * when test seams are passed without this key, no screen runs (so the
   * existing suites stay offline).
   */
  trustScreen?: TrustScreenRunner | null;
};

function trustScreenRunner(
  env: WitnessEnv | undefined,
  opts: WitnessOptions | undefined
): TrustScreenRunner | null {
  if ((env?.ERC8004_TRUST_SCREEN ?? "").toLowerCase() === "off") return null;
  if (opts === undefined) return liveTrustScreen;
  return opts.trustScreen ?? null;
}

export function witnessStoreFor(
  env: WitnessEnv | undefined,
  opts?: WitnessOptions
): WitnessStore | null {
  if (opts && "store" in opts) return opts.store ?? null;
  return env?.DB ? d1WitnessStore(env.DB) : null;
}

function storeUnavailable(): WitnessRefusal {
  return {
    status: 503,
    body: {
      error: "witness_store_unavailable",
      detail:
        "The observation store could not be read, so the call fails closed before settlement. No payment was taken.",
      settled: false,
    },
  };
}

type Observed = {
  subjectKey: string;
  kind: "url" | "sha256";
  subject: string;
  label: string | null;
  sha256: string;
  fetch: WitnessFetchResult | null;
};

async function observe(
  req: Extract<WitnessRequest, { kind: "url" | "sha256" }>,
  opts: WitnessOptions | undefined
): Promise<
  { ok: true; observed: Observed } | { ok: false; refusal: WitnessRefusal }
> {
  if (req.kind === "sha256") {
    return {
      ok: true,
      observed: {
        subjectKey: `sha256:${req.sha256}`,
        kind: "sha256",
        subject: req.sha256,
        label: req.label,
        sha256: req.sha256,
        fetch: null,
      },
    };
  }
  const fetched = await fetchForWitness(req.url, {
    fetchImpl: opts?.fetchImpl,
    resolveHost: opts?.resolveHost,
    now: opts?.now,
  });
  if (!fetched.ok) return fetched;
  return {
    ok: true,
    observed: {
      subjectKey: `url:${req.url}`,
      kind: "url",
      subject: req.url,
      label: req.label,
      sha256: fetched.result.sha256,
      fetch: fetched.result,
    },
  };
}

function subjectBlock(o: Observed): Record<string, unknown> {
  return {
    kind: o.kind,
    ...(o.kind === "url" ? { url: o.subject } : { sha256: o.subject }),
    ...(o.label ? { label: o.label } : {}),
  };
}

function fetchBlock(
  f: WitnessFetchResult | null
): Record<string, unknown> | null {
  if (!f) return null;
  return {
    finalUrl: f.finalUrl,
    httpStatus: f.httpStatus,
    contentType: f.contentType,
    contentLength: f.contentLength,
    bytesHashed: f.bytesHashed,
    redirects: f.redirects,
    fetchedAt: f.fetchedAt,
  };
}

export const WITNESS_DRY_RUN_URL_NOTE =
  "dry_run never fetches a url: it checks the URL (https, port 443, no credentials) and that its host resolves only to public addresses. The fetch and sha256 happen on the paid call, which re-checks every redirect; the hash, observationCount and change status are known only then.";

/**
 * Free ?dry_run=true for a witness body.
 *
 * url: validation only. Parse, SSRF checks, and the DNS check against
 * private ranges; the URL itself is never fetched, so dry_run cannot be used
 * as a free, unmetered server-side fetcher. The paid call fetches.
 *
 * sha256: no fetch is involved, so the preview reads the prior state and
 * returns what WOULD be recorded. Nothing is persisted, signed or settled.
 */
export async function witnessDryRun(
  req: WitnessRequest,
  env: WitnessEnv | undefined,
  opts?: WitnessOptions
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (req.kind === "none") throw new Error("not a witness request");
  if (req.kind === "invalid") return req.refusal;
  const store = witnessStoreFor(env, opts);
  if (!store) return storeUnavailable();
  if (req.kind === "url") {
    const dns = await hostRefusal(
      new URL(req.url),
      opts?.resolveHost ?? dohResolver()
    );
    if (dns) return dns;
    return {
      status: 200,
      body: {
        validated: true,
        fetched: false,
        wouldRecord: {
          type: WITNESS_TYPE,
          version: WITNESS_VERSION,
          subject: {
            kind: "url",
            url: req.url,
            ...(req.label ? { label: req.label } : {}),
          },
          sha256: null,
          fetch: null,
          unknowns: [...WITNESS_UNKNOWNS],
        },
        fetchDeferred: WITNESS_DRY_RUN_URL_NOTE,
        persisted: false,
        signed: false,
      },
    };
  }
  const seen = await observe(req, opts);
  if (!seen.ok) return seen.refusal;
  const o = seen.observed;
  let prior: Awaited<ReturnType<WitnessStore["read"]>>;
  try {
    prior = await store.read(o.subjectKey, o.sha256);
  } catch {
    return storeUnavailable();
  }
  const observedAt = (opts?.now?.() ?? new Date()).toISOString();
  const s = prior.subject;
  return {
    status: 200,
    body: {
      wouldRecord: {
        type: WITNESS_TYPE,
        version: WITNESS_VERSION,
        subject: subjectBlock(o),
        sha256: o.sha256,
        observedAt,
        firstSeenAt: s ? s.firstSeenAt : observedAt,
        lastSeenAt: observedAt,
        previousObservedAt: s ? s.lastSeenAt : null,
        observationCount: s ? s.observationCount + 1 : 1,
        changedSinceLastObservation: s ? s.lastSha256 !== o.sha256 : null,
        previousSha256: s ? s.lastSha256 : null,
        lastChangedAt: s
          ? s.lastSha256 !== o.sha256
            ? observedAt
            : s.lastChangedAt
          : observedAt,
        contentFirstSeenAt: prior.contentFirstSeenAt ?? observedAt,
        fetch: fetchBlock(o.fetch),
        unknowns: [...WITNESS_UNKNOWNS],
      },
      persisted: false,
      signed: false,
    },
  };
}

function newReceiptId(): string {
  return `dw_${crypto.randomUUID().replace(/-/g, "")}`;
}

/**
 * Paid witness hook for resolvePaidSealVerify: `prepare` (before settlement)
 * validates, fetches, hashes, checks the store and loads the signer;
 * `commit` (after settlement) persists, signs and stores the receipt.
 */
export function paidWitnessHook(
  req: Extract<WitnessRequest, { kind: "url" | "sha256" | "invalid" }>,
  env: WitnessEnv | undefined,
  opts: WitnessOptions | undefined,
  origin: string,
  counterparty: { address?: unknown; agentId?: unknown } | null = null
) {
  let observed: Observed | null = null;
  let signer: ReceiptSigner | null = null;
  let store: WitnessStore | null = null;
  return {
    async prepare(): Promise<
      { ok: true } | { ok: false; status: number; body: unknown }
    > {
      if (req.kind === "invalid") return { ok: false, ...req.refusal };
      store = witnessStoreFor(env, opts);
      if (!store) return { ok: false, ...storeUnavailable() };
      if (opts && "signer" in opts) {
        signer = opts.signer ?? null;
      } else {
        const loaded = await loadReceiptSigner(env);
        signer = loaded.ok ? loaded.signer : null;
      }
      if (!signer) {
        return {
          ok: false,
          status: 503,
          body: {
            error: "receipt_signing_not_configured",
            detail:
              "Observation receipts cannot be signed on this deployment, so the call fails closed before settlement. No payment was taken.",
            settled: false,
          },
        };
      }
      const seen = await observe(req, opts);
      if (!seen.ok) return { ok: false, ...seen.refusal };
      try {
        await store.read(seen.observed.subjectKey, seen.observed.sha256);
      } catch {
        return { ok: false, ...storeUnavailable() };
      }
      observed = seen.observed;
      return { ok: true };
    },
    async commit(
      settlement: PaidSettlementBlock
    ): Promise<Record<string, unknown>> {
      const o = observed!;
      // Additive, advisory ERC-8004 screen (read-only Arc RPC, short
      // timeout, never throws). Runs after settlement and changes nothing
      // about price, payTo or the 402 terms; it is signed with the receipt.
      const runner = trustScreenRunner(env, opts);
      let trustScreen: ReceiptTrustScreen | null = null;
      if (runner) {
        try {
          trustScreen = await receiptTrustScreen(
            runner,
            settlement.payer,
            counterparty
          );
        } catch {
          trustScreen = null;
        }
      }
      const observedAt = (opts?.now?.() ?? new Date()).toISOString();
      const base = {
        type: WITNESS_TYPE,
        version: WITNESS_VERSION,
        subject: subjectBlock(o),
        sha256: o.sha256,
        observedAt,
        fetch: fetchBlock(o.fetch),
        settlement,
        unknowns: [...WITNESS_UNKNOWNS],
        vantage: WITNESS_VANTAGE,
        // A witness says what bytes were seen when, never that they are true.
        verified: false,
        ...(trustScreen ? { trust_screen: trustScreen } : {}),
      };
      // Paid and settled: never drop the answer. If persisting or signing
      // fails, return the hash we computed and say what is missing.
      let rec: ObservationRecord;
      try {
        rec = await store!.record({
          subjectKey: o.subjectKey,
          kind: o.kind,
          subject: o.subject,
          sha256: o.sha256,
          observedAt,
          label: o.label,
        });
      } catch {
        return {
          ...base,
          firstSeenAt: null,
          lastSeenAt: null,
          observationCount: null,
          changedSinceLastObservation: null,
          previousSha256: null,
          receipt: null,
          warnings: ["observation_not_persisted"],
          timestamp: observedAt,
        };
      }
      const id = (opts?.newId ?? newReceiptId)();
      const observation = {
        ...base,
        receiptId: id,
        firstSeenAt: rec.firstSeenAt,
        lastSeenAt: rec.lastSeenAt,
        previousObservedAt: rec.previousObservedAt,
        observationCount: rec.observationCount,
        changedSinceLastObservation:
          rec.observationCount <= 1 ? null : rec.previousSha256 !== o.sha256,
        previousSha256: rec.previousSha256,
        lastChangedAt: rec.lastChangedAt,
        contentFirstSeenAt: rec.contentFirstSeenAt,
      };
      const payload = {
        iss: WITNESS_ISSUER,
        jti: id,
        iat: Math.floor(Date.parse(observedAt) / 1000),
        ...observation,
      };
      const receiptUrl = `${origin}${WITNESS_RECEIPT_PREFIX}${id}`;
      try {
        const jws = await signer!.sign(payload);
        try {
          await store!.saveReceipt({
            id,
            subjectKey: o.subjectKey,
            observedAt,
            payload,
            jws,
          });
        } catch {
          return {
            ...observation,
            receipt: {
              id,
              url: null,
              typ: RECEIPT_TYP,
              kid: signer!.kid,
              jwksUrl: signer!.jwksUrl,
              jws,
            },
            warnings: ["receipt_not_stored"],
            timestamp: observedAt,
          };
        }
        return {
          ...observation,
          receipt: {
            id,
            url: receiptUrl,
            typ: RECEIPT_TYP,
            kid: signer!.kid,
            jwksUrl: signer!.jwksUrl,
            jws,
          },
          timestamp: observedAt,
        };
      } catch {
        return {
          ...observation,
          receipt: null,
          warnings: ["receipt_not_signed"],
          timestamp: observedAt,
        };
      }
    },
  };
}

// ---------------------------------------------------- free receipt lookup

export function isWitnessReceiptPath(pathname: string): boolean {
  return pathname.startsWith(WITNESS_RECEIPT_PREFIX);
}

/** GET /api/v1/agent-verify/receipt/{id}: free, public, immutable. */
export async function witnessReceiptResponse(
  request: Request,
  env: WitnessEnv | undefined,
  opts?: WitnessOptions
): Promise<Response> {
  const json = (status: number, body: unknown, cache = "private, no-store") =>
    new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": cache,
        "Access-Control-Allow-Origin": "*",
      },
    });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json(405, { error: "method_not_allowed" });
  }
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  const id = path.slice(WITNESS_RECEIPT_PREFIX.length);
  if (!RECEIPT_ID_RE.test(id)) {
    return json(404, {
      error: "receipt_not_found",
      detail: "Receipt ids look like dw_ followed by 32 hex characters.",
    });
  }
  const store = witnessStoreFor(env, opts);
  if (!store) return json(503, storeUnavailable().body);
  let r: StoredReceipt | null;
  try {
    r = await store.getReceipt(id);
  } catch {
    return json(503, storeUnavailable().body);
  }
  if (!r) return json(404, { error: "receipt_not_found" });
  let kid: string | null = null;
  try {
    kid =
      (
        JSON.parse(
          atob(r.jws.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"))
        ) as { kid?: string }
      ).kid ?? null;
  } catch {
    kid = null;
  }
  return json(
    200,
    {
      id: r.id,
      typ: RECEIPT_TYP,
      kid,
      jwksUrl:
        env?.RECEIPT_JWKS_URL || "https://authichain.com/.well-known/jwks.json",
      jws: r.jws,
      observation: r.payload,
      verify:
        "Split jws on '.', take the JWKS key whose kid equals the protected header kid, and check the Ed25519 (EdDSA) signature over '<header>.<payload>' (RFC 7515). The payload is the observation shown here.",
    },
    "public, max-age=86400, immutable"
  );
}

// -------------------------------------------------------------- discovery

/**
 * The paid 200 body for {"url":"https://example.com/"} on first sight. The
 * hash and sizes are what example.com served on 2026-12-23; the page can
 * change, which is exactly what a repeat call would report.
 */
export function driftWitnessOutputExample(): Record<string, unknown> {
  const at = "2026-12-23T22:00:00.000Z";
  return {
    type: WITNESS_TYPE,
    version: WITNESS_VERSION,
    subject: { kind: "url", url: WITNESS_EXAMPLE_URL },
    sha256: "25ddf2c883e0d1958ea971d279a7e4f0fd446724ee3db7db19dadabd4a62e484",
    observedAt: at,
    fetch: {
      finalUrl: WITNESS_EXAMPLE_URL,
      httpStatus: 200,
      contentType: "text/html; charset=utf-8",
      contentLength: 577,
      bytesHashed: 577,
      redirects: 0,
      fetchedAt: at,
    },
    settlement: {
      payer: "0x0000000000000000000000000000000000000000",
      amountAtomic: "50000",
      txHash: "0x",
      trustless: true,
    },
    unknowns: [...WITNESS_UNKNOWNS],
    vantage: WITNESS_VANTAGE,
    verified: false,
    receiptId: "dw_00000000000000000000000000000000",
    firstSeenAt: at,
    lastSeenAt: at,
    previousObservedAt: null,
    observationCount: 1,
    changedSinceLastObservation: null,
    previousSha256: null,
    lastChangedAt: at,
    contentFirstSeenAt: at,
    receipt: {
      id: "dw_00000000000000000000000000000000",
      url: "https://authichain.com/api/v1/agent-verify/receipt/dw_00000000000000000000000000000000",
      typ: RECEIPT_TYP,
      kid: "<RECEIPT_SIGNING_KID>",
      jwksUrl: "https://authichain.com/.well-known/jwks.json",
      jws: "<header>.<payload>.<signature>",
    },
    timestamp: at,
  };
}

/** Bazaar discovery for authichain-com: a real URL example, not a placeholder seal. */
export function driftWitnessDiscovery(): X402BazaarExtension {
  return {
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "POST",
          bodyType: "json",
          body: { url: WITNESS_EXAMPLE_URL },
        },
        output: { type: "json", example: driftWitnessOutputExample() },
      },
      schema: {
        type: "object",
        $schema: "https://json-schema.org/draft/2020-12/schema",
        required: ["input"],
        additionalProperties: false,
        properties: {
          input: {
            type: "object",
            required: ["type", "method", "bodyType", "body"],
            additionalProperties: false,
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["POST", "PUT", "PATCH"] },
              bodyType: {
                type: "string",
                enum: ["json", "form-data", "text"],
              },
              body: {
                type: "object",
                description:
                  "Send exactly one of url, sha256 or sealId. url and sha256 return a signed Drift Witness observation receipt; sealId returns the seal registry baseline.",
                properties: {
                  url: {
                    type: "string",
                    format: "uri",
                    pattern: "^https://",
                    maxLength: WITNESS_MAX_URL_LENGTH,
                    description:
                      "Public https URL (port 443) to fetch and sha256-hash server-side. Max 5 MB body, 3 redirects, 10 s.",
                  },
                  sha256: {
                    type: "string",
                    pattern: "^[0-9a-fA-F]{64}$",
                    description: "A sha256 you computed yourself, to witness.",
                  },
                  label: {
                    type: "string",
                    maxLength: WITNESS_MAX_LABEL_LENGTH,
                    description:
                      "Optional free-text label stored with the subject.",
                  },
                  sealId: {
                    type: "string",
                    format: "uuid",
                    description: "AuthiChain seal UUID (registry baseline).",
                  },
                },
              },
            },
          },
          output: {
            type: "object",
            required: ["type"],
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object", additionalProperties: true },
            },
          },
        },
      },
    },
  };
}
