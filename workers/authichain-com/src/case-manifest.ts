/**
 * Case Manifest: the agent-callable version of AuthiChain's $250 evidence
 * reconstruction, sold per call over x402.
 *
 *   POST /api/v1/case-manifest           $0.50 USDC on Base (500000 atomic)
 *   POST /api/v1/case-manifest?dry_run=true   free: validate + output shape
 *
 * Input (JSON, body <= 256 KB):
 *   { case_id?, files: [{name, sha256, size?, date?, source?}] (1..200),
 *     events?: [{date, description, file_ref?}] (<= 500),
 *     claims?: [{text, file_refs}] (<= 200) }
 *
 * Output (signed with the same RECEIPT_SIGNING_KEY / kid / JWKS as the
 * x402 receipt and Drift Witness): a deterministic manifest (canonical file
 * list + its SHA-256), a chronology, an exception register (conflicts vs
 * gaps), a per-claim status, and a fixed limitations block.
 *
 * AuthiChain never sees file contents: everything here is computed from the
 * caller's own hashes and metadata. Nothing is stored. Invalid input is
 * refused before settlement, so a refused call is never charged.
 */
import { createHash } from "node:crypto";
import type {
  PaidSettlementBlock,
  PaidWitnessHook,
} from "../../../src/lib/paid-seal-verify";
import type { X402BazaarExtension } from "../../../src/lib/x402";
import { stableStringify } from "../../../src/lib/x402-tiers";
import {
  loadReceiptSigner,
  RECEIPT_TYP,
  type ReceiptEnv,
  type ReceiptSigner,
} from "./x402-receipt";

// ------------------------------------------------------------- constants

export const CASE_MANIFEST_PATH = "/api/v1/case-manifest";
export const CASE_MANIFEST_PRICE_USD = 0.5;
export const CASE_MANIFEST_AMOUNT_ATOMIC = "500000";
export const CASE_MANIFEST_LEDGER = "x402_spend_case_manifest";
export const CASE_MANIFEST_TYPE = "authichain.case-manifest";
export const CASE_MANIFEST_VERSION = "case-manifest/0.1";
export const CASE_MANIFEST_ISSUER = "https://authichain.com";
export const CASE_MANIFEST_CANONICALIZATION =
  "sha256 over UTF-8 JSON of {version, case_id, files} with object keys sorted lexicographically and no whitespace; files sorted by name, then sha256, then size, date and source (absent sorts first); sha256 lowercased; exact duplicate entries collapsed";

export const CASE_LIMITS = {
  maxBodyBytes: 256 * 1024,
  maxFiles: 200,
  maxEvents: 500,
  maxClaims: 200,
  maxRefsPerItem: 50,
  maxNameLength: 512,
  maxSourceLength: 512,
  maxTextLength: 2000,
  maxCaseIdLength: 128,
} as const;

export const CASE_MANIFEST_LIMITATIONS = {
  scope:
    "documentary consistency check of caller-supplied hashes and metadata only; AuthiChain never sees file contents; not a certification, legal advice, or security audit",
  notAssessed: [
    "file_contents",
    "hash_correctness_against_real_files",
    "authenticity_or_authorship",
    "truth_of_claims_or_events",
    "chain_of_custody_outside_supplied_metadata",
  ],
  claimStatusMeaning:
    "SUPPORTED: every cited file is in the manifest and none is in a conflict. INCONCLUSIVE: some cited files resolve but at least one is missing, ambiguous, or in a conflict. UNSUPPORTED: no citation resolves to a manifest file. Status is documentary support only, never a truth verdict.",
} as const;

export const CASE_MANIFEST_DESCRIPTION =
  'Case Manifest for agents ($0.50 USDC on Base): POST {"files":[{"name","sha256","size?","date?","source?"}],"events?":[{"date","description","file_ref?"}],"claims?":[{"text","file_refs"}]} and get an Ed25519-signed (JWS) deterministic manifest with its SHA-256, a chronology linked to supporting files, an exception register (conflicts: same name/different hash, same hash/different names, event dated before its file, claim citing a missing file; gaps: unsupported claims or events, unreferenced files) and per-claim SUPPORTED / UNSUPPORTED / INCONCLUSIVE. Hashes and metadata only; AuthiChain never sees file contents. Not a certification, legal advice, or security audit. ?dry_run=true validates free.';

export const CASE_MANIFEST_TAGS = [
  "evidence",
  "manifest",
  "chronology",
  "provenance",
  "litigation-support",
] as const;

export type ConflictType =
  | "SAME_NAME_DIFFERENT_HASH"
  | "SAME_HASH_DIFFERENT_NAMES"
  | "EVENT_PREDATES_FILE"
  | "CLAIM_CITES_MISSING_FILE";
export type GapType =
  "CLAIM_UNSUPPORTED" | "EVENT_UNSUPPORTED" | "FILE_UNREFERENCED";
export type ClaimStatus = "SUPPORTED" | "UNSUPPORTED" | "INCONCLUSIVE";

const SHA256_RE = /^[0-9a-f]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

// ----------------------------------------------------------- input types

export type CaseFile = {
  name: string;
  sha256: string;
  size?: number;
  date?: string;
  source?: string;
};
export type CaseEvent = {
  date: string;
  description: string;
  file_refs: string[];
};
export type CaseClaim = { text: string; file_refs: string[] };
export type CaseInput = {
  case_id: string | null;
  files: CaseFile[];
  events: CaseEvent[];
  claims: CaseClaim[];
};

export type CaseRefusal = {
  status: number;
  body: {
    error: string;
    detail: string;
    settled: false;
    field?: string;
  };
};

function refuse(
  status: number,
  error: string,
  detail: string,
  field?: string
): CaseRefusal {
  return {
    status,
    body: {
      error,
      detail: `${detail} No payment was taken.`,
      settled: false,
      ...(field ? { field } : {}),
    },
  };
}

function invalid(field: string, detail: string): CaseRefusal {
  return refuse(400, "case_input_invalid", `${field}: ${detail}`, field);
}

function tooMany(field: string, max: number): CaseRefusal {
  return refuse(
    413,
    "case_limits_exceeded",
    `${field} has more than ${max} entries.`,
    field
  );
}

function text(
  v: unknown,
  field: string,
  max: number,
  required: boolean
): { ok: true; value: string | undefined } | { ok: false; r: CaseRefusal } {
  if (v === undefined || v === null) {
    return required
      ? { ok: false, r: invalid(field, "is required.") }
      : { ok: true, value: undefined };
  }
  if (typeof v !== "string") {
    return { ok: false, r: invalid(field, "must be a string.") };
  }
  const t = v.trim();
  if (!t || t.length > max || CONTROL_RE.test(t)) {
    return {
      ok: false,
      r: invalid(field, `must be 1 to ${max} printable characters.`),
    };
  }
  return { ok: true, value: t };
}

/** Parsed date for ordering: day precision when only a date was given. */
type When = { ms: number; dayOnly: boolean; day: string };

export function parseCaseDate(v: string): When | null {
  const d = DATE_ONLY_RE.exec(v);
  if (d) {
    const ms = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]));
    const back = new Date(ms).toISOString().slice(0, 10);
    return back === v ? { ms, dayOnly: true, day: v } : null;
  }
  if (!DATE_TIME_RE.test(v)) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  return { ms, dayOnly: false, day: new Date(ms).toISOString().slice(0, 10) };
}

/** -1 / 0 / 1; compares at day precision when either side is date-only. */
export function compareWhen(a: When, b: When): number {
  if (a.dayOnly || b.dayOnly) {
    return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
  }
  return a.ms < b.ms ? -1 : a.ms > b.ms ? 1 : 0;
}

function dateField(
  v: unknown,
  field: string,
  required: boolean
): { ok: true; value: string | undefined } | { ok: false; r: CaseRefusal } {
  const t = text(v, field, 64, required);
  if (!t.ok || t.value === undefined) return t;
  if (!parseCaseDate(t.value)) {
    return {
      ok: false,
      r: invalid(
        field,
        "must be YYYY-MM-DD or an ISO 8601 date-time with a zone (Z or +hh:mm)."
      ),
    };
  }
  return t;
}

function refs(
  v: unknown,
  field: string,
  required: boolean
): { ok: true; value: string[] } | { ok: false; r: CaseRefusal } {
  if (v === undefined || v === null) {
    return required
      ? { ok: false, r: invalid(field, "is required (use [] for none).") }
      : { ok: true, value: [] };
  }
  const list = typeof v === "string" ? [v] : v;
  if (!Array.isArray(list)) {
    return {
      ok: false,
      r: invalid(field, "must be a file name or sha256, or an array of them."),
    };
  }
  if (list.length > CASE_LIMITS.maxRefsPerItem) {
    return { ok: false, r: tooMany(field, CASE_LIMITS.maxRefsPerItem) };
  }
  const out: string[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const t = text(list[i], `${field}[${i}]`, CASE_LIMITS.maxNameLength, true);
    if (!t.ok) return t;
    if (!out.includes(t.value!)) out.push(t.value!);
  }
  return { ok: true, value: out };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Byte length of a body as UTF-8. */
export function utf8Length(s: string): number {
  return new TextEncoder().encode(s).byteLength;
}

/**
 * Validate a raw request body. Never throws; every refusal is a 400/413
 * that happens before any settlement.
 */
export function parseCaseManifestRequest(
  bodyText: string
): { ok: true; input: CaseInput } | { ok: false; refusal: CaseRefusal } {
  if (utf8Length(bodyText) > CASE_LIMITS.maxBodyBytes) {
    return {
      ok: false,
      refusal: refuse(
        413,
        "case_body_too_large",
        `The JSON body is over ${CASE_LIMITS.maxBodyBytes} bytes (256 KB).`
      ),
    };
  }
  let raw: unknown;
  try {
    raw = bodyText.trim() ? JSON.parse(bodyText) : undefined;
  } catch {
    return {
      ok: false,
      refusal: refuse(400, "case_input_invalid", "The body is not valid JSON."),
    };
  }
  if (!isObject(raw)) {
    return {
      ok: false,
      refusal: refuse(
        400,
        "case_input_invalid",
        "The body must be a JSON object with a files array."
      ),
    };
  }
  const caseId = text(
    raw.case_id,
    "case_id",
    CASE_LIMITS.maxCaseIdLength,
    false
  );
  if (!caseId.ok) return { ok: false, refusal: caseId.r };

  if (!Array.isArray(raw.files) || raw.files.length === 0) {
    return {
      ok: false,
      refusal: invalid("files", "must be a non-empty array."),
    };
  }
  if (raw.files.length > CASE_LIMITS.maxFiles) {
    return { ok: false, refusal: tooMany("files", CASE_LIMITS.maxFiles) };
  }
  const files: CaseFile[] = [];
  for (let i = 0; i < raw.files.length; i += 1) {
    const f = raw.files[i];
    const at = `files[${i}]`;
    if (!isObject(f)) {
      return { ok: false, refusal: invalid(at, "must be an object.") };
    }
    const name = text(f.name, `${at}.name`, CASE_LIMITS.maxNameLength, true);
    if (!name.ok) return { ok: false, refusal: name.r };
    const h = typeof f.sha256 === "string" ? f.sha256.trim().toLowerCase() : "";
    if (!SHA256_RE.test(h)) {
      return {
        ok: false,
        refusal: invalid(`${at}.sha256`, "must be 64 hexadecimal characters."),
      };
    }
    const file: CaseFile = { name: name.value!, sha256: h };
    if (f.size !== undefined && f.size !== null) {
      if (
        typeof f.size !== "number" ||
        !Number.isSafeInteger(f.size) ||
        f.size < 0
      ) {
        return {
          ok: false,
          refusal: invalid(`${at}.size`, "must be a non-negative integer."),
        };
      }
      file.size = f.size;
    }
    const date = dateField(f.date, `${at}.date`, false);
    if (!date.ok) return { ok: false, refusal: date.r };
    if (date.value !== undefined) file.date = date.value;
    const source = text(
      f.source,
      `${at}.source`,
      CASE_LIMITS.maxSourceLength,
      false
    );
    if (!source.ok) return { ok: false, refusal: source.r };
    if (source.value !== undefined) file.source = source.value;
    files.push(file);
  }

  const events: CaseEvent[] = [];
  if (raw.events !== undefined && raw.events !== null) {
    if (!Array.isArray(raw.events)) {
      return { ok: false, refusal: invalid("events", "must be an array.") };
    }
    if (raw.events.length > CASE_LIMITS.maxEvents) {
      return { ok: false, refusal: tooMany("events", CASE_LIMITS.maxEvents) };
    }
    for (let i = 0; i < raw.events.length; i += 1) {
      const e = raw.events[i];
      const at = `events[${i}]`;
      if (!isObject(e)) {
        return { ok: false, refusal: invalid(at, "must be an object.") };
      }
      const date = dateField(e.date, `${at}.date`, true);
      if (!date.ok) return { ok: false, refusal: date.r };
      const desc = text(
        e.description,
        `${at}.description`,
        CASE_LIMITS.maxTextLength,
        true
      );
      if (!desc.ok) return { ok: false, refusal: desc.r };
      const r = refs(e.file_ref ?? e.file_refs, `${at}.file_ref`, false);
      if (!r.ok) return { ok: false, refusal: r.r };
      events.push({
        date: date.value!,
        description: desc.value!,
        file_refs: r.value,
      });
    }
  }

  const claims: CaseClaim[] = [];
  if (raw.claims !== undefined && raw.claims !== null) {
    if (!Array.isArray(raw.claims)) {
      return { ok: false, refusal: invalid("claims", "must be an array.") };
    }
    if (raw.claims.length > CASE_LIMITS.maxClaims) {
      return { ok: false, refusal: tooMany("claims", CASE_LIMITS.maxClaims) };
    }
    for (let i = 0; i < raw.claims.length; i += 1) {
      const c = raw.claims[i];
      const at = `claims[${i}]`;
      if (!isObject(c)) {
        return { ok: false, refusal: invalid(at, "must be an object.") };
      }
      const t = text(c.text, `${at}.text`, CASE_LIMITS.maxTextLength, true);
      if (!t.ok) return { ok: false, refusal: t.r };
      const r = refs(c.file_refs, `${at}.file_refs`, true);
      if (!r.ok) return { ok: false, refusal: r.r };
      claims.push({ text: t.value!, file_refs: r.value });
    }
  }

  return {
    ok: true,
    input: { case_id: caseId.value ?? null, files, events, claims },
  };
}

// --------------------------------------------------------------- analysis

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpOpt<T extends string | number>(
  a: T | undefined,
  b: T | undefined
): number {
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareFiles(a: CaseFile, b: CaseFile): number {
  return (
    cmpStr(a.name, b.name) ||
    cmpStr(a.sha256, b.sha256) ||
    cmpOpt(a.size, b.size) ||
    cmpOpt(a.date, b.date) ||
    cmpOpt(a.source, b.source)
  );
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

type FileRef = { name: string; sha256: string };
type Resolution = {
  ref: string;
  matchedBy: "name" | "sha256" | null;
  files: FileRef[];
};

export type ConflictEntry = {
  id: string;
  type: ConflictType;
  detail: string;
  name?: string;
  names?: string[];
  sha256?: string;
  hashes?: string[];
  event_index?: number;
  event_date?: string;
  file?: FileRef & { date: string };
  claim_index?: number;
  missing_ref?: string;
};

export type GapEntry = {
  id: string;
  type: GapType;
  detail: string;
  claim_index?: number;
  event_index?: number;
  file?: FileRef;
  unresolved_refs?: string[];
};

export type CaseAnalysis = {
  type: typeof CASE_MANIFEST_TYPE;
  version: typeof CASE_MANIFEST_VERSION;
  case_id: string | null;
  manifest: {
    canonicalization: string;
    file_count: number;
    duplicate_entries_collapsed: number;
    files: CaseFile[];
    sha256: string;
  };
  chronology: Array<{
    position: number;
    event_index: number;
    date: string;
    description: string;
    file_refs: string[];
    supporting_files: FileRef[];
    unresolved_refs: string[];
    linked: boolean;
  }>;
  exceptions: { conflicts: ConflictEntry[]; gaps: GapEntry[] };
  claims: Array<{
    claim_index: number;
    text: string;
    file_refs: string[];
    status: ClaimStatus;
    supporting_files: FileRef[];
    unresolved_refs: string[];
    reasons: string[];
  }>;
  summary: {
    files: number;
    events: number;
    claims: number;
    conflicts: number;
    gaps: number;
    claims_supported: number;
    claims_inconclusive: number;
    claims_unsupported: number;
  };
  analysis_sha256: string;
  limitations: typeof CASE_MANIFEST_LIMITATIONS;
};

/** Canonical manifest only: sorted, de-duplicated file list and its hash. */
export function canonicalManifest(input: Pick<CaseInput, "case_id" | "files">) {
  const sorted = [...input.files].sort(compareFiles);
  const files: CaseFile[] = [];
  let collapsed = 0;
  for (const f of sorted) {
    const prev = files[files.length - 1];
    if (prev && compareFiles(prev, f) === 0) {
      collapsed += 1;
      continue;
    }
    files.push(f);
  }
  const sha256 = sha256Hex(
    stableStringify({
      version: CASE_MANIFEST_VERSION,
      case_id: input.case_id,
      files,
    })
  );
  return { files, collapsed, sha256 };
}

/**
 * Pure, deterministic analysis: the same input (same files in any order,
 * same events and claims) always gives the same manifest hash and the same
 * analysis hash. No clock, no randomness, no network.
 */
export function analyzeCase(input: CaseInput): CaseAnalysis {
  const m = canonicalManifest(input);
  const files = m.files;

  const byName = new Map<string, CaseFile[]>();
  const byHash = new Map<string, CaseFile[]>();
  for (const f of files) {
    byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
    byHash.set(f.sha256, [...(byHash.get(f.sha256) ?? []), f]);
  }

  const resolve = (ref: string): Resolution => {
    const named = byName.get(ref);
    if (named) {
      return {
        ref,
        matchedBy: "name",
        files: uniqRefs(named.map(f => ({ name: f.name, sha256: f.sha256 }))),
      };
    }
    const h = ref.toLowerCase();
    const hashed = SHA256_RE.test(h) ? byHash.get(h) : undefined;
    if (hashed) {
      return {
        ref,
        matchedBy: "sha256",
        files: uniqRefs(hashed.map(f => ({ name: f.name, sha256: f.sha256 }))),
      };
    }
    return { ref, matchedBy: null, files: [] };
  };

  // ---- conflicts (a): identity collisions
  type Draft = Omit<ConflictEntry, "id">;
  const conflicts: Draft[] = [];
  const conflictNames = new Set<string>();
  const conflictHashes = new Set<string>();
  for (const [name, list] of [...byName.entries()].sort(([a], [b]) =>
    cmpStr(a, b)
  )) {
    const hashes = [...new Set(list.map(f => f.sha256))].sort();
    if (hashes.length > 1) {
      conflictNames.add(name);
      conflicts.push({
        type: "SAME_NAME_DIFFERENT_HASH",
        detail: `"${name}" is listed with ${hashes.length} different sha256 values.`,
        name,
        hashes,
      });
    }
  }
  for (const [hash, list] of [...byHash.entries()].sort(([a], [b]) =>
    cmpStr(a, b)
  )) {
    const names = [...new Set(list.map(f => f.name))].sort();
    if (names.length > 1) {
      conflictHashes.add(hash);
      conflicts.push({
        type: "SAME_HASH_DIFFERENT_NAMES",
        detail: `sha256 ${hash.slice(0, 12)}… is listed under ${names.length} different names.`,
        sha256: hash,
        names,
      });
    }
  }
  const inConflict = (f: FileRef) =>
    conflictNames.has(f.name) || conflictHashes.has(f.sha256);

  // ---- chronology (events sorted by date, then description, then index)
  const evs = input.events.map((e, i) => ({
    e,
    i,
    when: parseCaseDate(e.date)!,
  }));
  evs.sort(
    (a, b) =>
      compareWhen(a.when, b.when) ||
      a.when.ms - b.when.ms ||
      cmpStr(a.e.description, b.e.description) ||
      a.i - b.i
  );
  const referenced = new Set<string>(); // name\u0000sha256
  const keyOf = (f: FileRef) => `${f.name}\u0000${f.sha256}`;
  const gaps: Array<Omit<GapEntry, "id">> = [];
  const predates: Draft[] = [];
  const chronology = evs.map(({ e, i, when }, position) => {
    const res = e.file_refs.map(resolve);
    const supporting = uniqRefs(res.flatMap(r => r.files));
    const unresolved = res.filter(r => !r.matchedBy).map(r => r.ref);
    for (const f of supporting) referenced.add(keyOf(f));
    // An event dated before a file it relies on.
    for (const s of supporting) {
      for (const f of files) {
        if (f.name !== s.name || f.sha256 !== s.sha256 || !f.date) continue;
        const fw = parseCaseDate(f.date)!;
        if (compareWhen(when, fw) < 0) {
          predates.push({
            type: "EVENT_PREDATES_FILE",
            detail: `Event ${i} (${e.date}) is dated before the file it cites, "${f.name}" (${f.date}).`,
            event_index: i,
            event_date: e.date,
            file: { name: f.name, sha256: f.sha256, date: f.date },
          });
        }
      }
    }
    if (supporting.length === 0) {
      gaps.push({
        type: "EVENT_UNSUPPORTED",
        detail:
          e.file_refs.length === 0
            ? `Event ${i} (${e.date}) cites no file.`
            : `Event ${i} (${e.date}) cites only files that are not in the manifest.`,
        event_index: i,
        ...(unresolved.length ? { unresolved_refs: unresolved } : {}),
      });
    }
    return {
      position,
      event_index: i,
      date: e.date,
      description: e.description,
      file_refs: e.file_refs,
      supporting_files: supporting,
      unresolved_refs: unresolved,
      linked: supporting.length > 0,
    };
  });
  predates.sort(
    (a, b) =>
      (a.event_index ?? 0) - (b.event_index ?? 0) ||
      cmpStr(a.file!.name, b.file!.name) ||
      cmpStr(a.file!.sha256, b.file!.sha256)
  );
  conflicts.push(...uniqueDrafts(predates));

  // ---- claims
  const missingClaims: Draft[] = [];
  const claims = input.claims.map((c, i) => {
    const res = c.file_refs.map(resolve);
    const supporting = uniqRefs(res.flatMap(r => r.files));
    const unresolved = res.filter(r => !r.matchedBy).map(r => r.ref);
    for (const f of supporting) referenced.add(keyOf(f));
    for (const ref of unresolved) {
      missingClaims.push({
        type: "CLAIM_CITES_MISSING_FILE",
        detail: `Claim ${i} cites "${ref}", which is not a file name or sha256 in the manifest.`,
        claim_index: i,
        missing_ref: ref,
      });
    }
    const reasons: string[] = [];
    let status: ClaimStatus;
    if (c.file_refs.length === 0) {
      status = "UNSUPPORTED";
      reasons.push("no_file_cited");
      gaps.push({
        type: "CLAIM_UNSUPPORTED",
        detail: `Claim ${i} cites no file.`,
        claim_index: i,
      });
    } else if (supporting.length === 0) {
      status = "UNSUPPORTED";
      reasons.push("cited_files_missing");
      gaps.push({
        type: "CLAIM_UNSUPPORTED",
        detail: `Claim ${i} cites only files that are not in the manifest.`,
        claim_index: i,
        unresolved_refs: unresolved,
      });
    } else {
      if (unresolved.length) reasons.push("some_cited_files_missing");
      if (res.some(r => r.matchedBy && r.files.length > 1)) {
        reasons.push("citation_ambiguous");
      }
      if (supporting.some(inConflict)) reasons.push("cited_file_in_conflict");
      status = reasons.length ? "INCONCLUSIVE" : "SUPPORTED";
    }
    return {
      claim_index: i,
      text: c.text,
      file_refs: c.file_refs,
      status,
      supporting_files: supporting,
      unresolved_refs: unresolved,
      reasons,
    };
  });
  conflicts.push(...missingClaims);

  // ---- gaps: files nothing references
  for (const f of files) {
    const k = keyOf(f);
    if (referenced.has(k)) continue;
    referenced.add(k); // one gap per distinct (name, sha256)
    gaps.push({
      type: "FILE_UNREFERENCED",
      detail: `"${f.name}" is not cited by any event or claim.`,
      file: { name: f.name, sha256: f.sha256 },
    });
  }

  const gapOrder: GapType[] = [
    "CLAIM_UNSUPPORTED",
    "EVENT_UNSUPPORTED",
    "FILE_UNREFERENCED",
  ];
  gaps.sort(
    (a, b) =>
      gapOrder.indexOf(a.type) - gapOrder.indexOf(b.type) ||
      (a.claim_index ?? -1) - (b.claim_index ?? -1) ||
      (a.event_index ?? -1) - (b.event_index ?? -1) ||
      cmpStr(a.file?.name ?? "", b.file?.name ?? "") ||
      cmpStr(a.file?.sha256 ?? "", b.file?.sha256 ?? "")
  );

  const conflictList: ConflictEntry[] = conflicts.map((c, n) => ({
    id: `C-${String(n + 1).padStart(3, "0")}`,
    ...c,
  }));
  const gapList: GapEntry[] = gaps.map((g, n) => ({
    id: `G-${String(n + 1).padStart(3, "0")}`,
    ...g,
  }));

  const count = (s: ClaimStatus) => claims.filter(c => c.status === s).length;
  const core = {
    type: CASE_MANIFEST_TYPE,
    version: CASE_MANIFEST_VERSION,
    case_id: input.case_id,
    manifest: {
      canonicalization: CASE_MANIFEST_CANONICALIZATION,
      file_count: files.length,
      duplicate_entries_collapsed: m.collapsed,
      files,
      sha256: m.sha256,
    },
    chronology,
    exceptions: { conflicts: conflictList, gaps: gapList },
    claims,
    summary: {
      files: files.length,
      events: input.events.length,
      claims: input.claims.length,
      conflicts: conflictList.length,
      gaps: gapList.length,
      claims_supported: count("SUPPORTED"),
      claims_inconclusive: count("INCONCLUSIVE"),
      claims_unsupported: count("UNSUPPORTED"),
    },
    limitations: CASE_MANIFEST_LIMITATIONS,
  } as const;
  return {
    ...core,
    analysis_sha256: sha256Hex(stableStringify(core)),
  } as CaseAnalysis;
}

function uniqRefs(list: FileRef[]): FileRef[] {
  const seen = new Set<string>();
  const out: FileRef[] = [];
  for (const f of [...list].sort(
    (a, b) => cmpStr(a.name, b.name) || cmpStr(a.sha256, b.sha256)
  )) {
    const k = `${f.name}\u0000${f.sha256}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }
  return out;
}

function uniqueDrafts<T>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter(x => {
    const k = stableStringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// --------------------------------------------------------------- dry run

/** Free dry run: validation and counts only. Nothing analysed, signed or stored. */
export function caseManifestDryRun(bodyText: string): {
  status: number;
  body: Record<string, unknown>;
} {
  const parsed = parseCaseManifestRequest(bodyText);
  if (!parsed.ok) return parsed.refusal;
  const { input } = parsed;
  return {
    status: 200,
    body: {
      valid: true,
      case_id: input.case_id,
      counts: {
        files: input.files.length,
        events: input.events.length,
        claims: input.claims.length,
        bodyBytes: utf8Length(bodyText),
      },
      limits: CASE_LIMITS,
      analysed: false,
      signed: false,
      stored: false,
      note: "dry_run checks the input only. The manifest hash, chronology, exception register and claim statuses are computed and signed on the paid call.",
      outputShape: caseManifestOutputExample(),
    },
  };
}

// ------------------------------------------------------------ paid hook

export type CaseManifestEnv = ReceiptEnv & {
  /** "off" drops the additive ERC-8004 trust_screen block (when present). */
  ERC8004_TRUST_SCREEN?: string;
};

export type CaseManifestOptions = {
  signer?: ReceiptSigner | null;
  now?: () => Date;
  newId?: () => string;
};

function newCaseReceiptId(): string {
  return `cm_${crypto.randomUUID().replace(/-/g, "")}`;
}

/**
 * Paid hook for resolvePaidSealVerify: `prepare` (before settlement)
 * validates the body, runs the analysis and loads the signer; `commit`
 * (after settlement) signs. A refusal in prepare is never charged.
 */
export function paidCaseManifestHook(
  bodyText: string,
  env: CaseManifestEnv | undefined,
  opts: CaseManifestOptions | undefined
): PaidWitnessHook {
  let analysis: CaseAnalysis | null = null;
  let signer: ReceiptSigner | null = null;
  return {
    async prepare() {
      const parsed = parseCaseManifestRequest(bodyText);
      if (!parsed.ok) return { ok: false, ...parsed.refusal };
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
              "Case manifests cannot be signed on this deployment, so the call fails closed before settlement. No payment was taken.",
            settled: false,
          },
        };
      }
      analysis = analyzeCase(parsed.input);
      return { ok: true };
    },
    async commit(settlement: PaidSettlementBlock) {
      const a = analysis!;
      const issuedAt = (opts?.now?.() ?? new Date()).toISOString();
      const id = (opts?.newId ?? newCaseReceiptId)();
      const body = {
        ...a,
        receiptId: id,
        issuedAt,
        settlement,
        verified: false,
      };
      const payload = {
        iss: CASE_MANIFEST_ISSUER,
        jti: id,
        iat: Math.floor(Date.parse(issuedAt) / 1000),
        ...body,
      };
      try {
        const jws = await signer!.sign(payload);
        return {
          ...body,
          receipt: {
            id,
            typ: RECEIPT_TYP,
            kid: signer!.kid,
            jwksUrl: signer!.jwksUrl,
            jws,
          },
          timestamp: issuedAt,
        };
      } catch {
        // Paid and settled: never drop the answer.
        return {
          ...body,
          receipt: null,
          warnings: ["receipt_not_signed"],
          timestamp: issuedAt,
        };
      }
    },
  };
}

// -------------------------------------------------------------- discovery

const EX_A = "a".repeat(64);
const EX_B = "b".repeat(64);

export function caseManifestInputExample(): Record<string, unknown> {
  return {
    case_id: "example-001",
    files: [
      {
        name: "invoice.pdf",
        sha256: EX_A,
        size: 48213,
        date: "2026-03-02",
        source: "email export",
      },
      { name: "photo.jpg", sha256: EX_B, date: "2026-03-05" },
    ],
    events: [
      {
        date: "2026-03-01",
        description: "Order placed",
        file_ref: "invoice.pdf",
      },
      {
        date: "2026-03-05",
        description: "Item photographed",
        file_ref: "photo.jpg",
      },
    ],
    claims: [
      { text: "The item was ordered in March", file_refs: ["invoice.pdf"] },
      { text: "The item arrived damaged", file_refs: ["delivery-note.pdf"] },
    ],
  };
}

/** The paid 200 body for caseManifestInputExample() (receipt fields are placeholders). */
export function caseManifestOutputExample(): Record<string, unknown> {
  const parsed = parseCaseManifestRequest(
    JSON.stringify(caseManifestInputExample())
  );
  if (!parsed.ok) throw new Error("case manifest example is invalid");
  const a = analyzeCase(parsed.input);
  const at = "2026-12-24T03:00:00.000Z";
  return {
    ...a,
    receiptId: "cm_00000000000000000000000000000000",
    issuedAt: at,
    settlement: {
      payer: "0x0000000000000000000000000000000000000000",
      amountAtomic: CASE_MANIFEST_AMOUNT_ATOMIC,
      txHash: "0x",
      trustless: true,
    },
    verified: false,
    receipt: {
      id: "cm_00000000000000000000000000000000",
      typ: RECEIPT_TYP,
      kid: "<RECEIPT_SIGNING_KID>",
      jwksUrl: "https://authichain.com/.well-known/jwks.json",
      jws: "<header>.<payload>.<signature>",
    },
    timestamp: at,
  };
}

/** JSON Schema of the request body (shared by Bazaar, OpenAPI and the catalog). */
export function caseManifestBodySchema(): Record<string, unknown> {
  const ref = {
    oneOf: [
      { type: "string", maxLength: CASE_LIMITS.maxNameLength },
      {
        type: "array",
        maxItems: CASE_LIMITS.maxRefsPerItem,
        items: { type: "string", maxLength: CASE_LIMITS.maxNameLength },
      },
    ],
    description: "A file name or sha256 from files[] (or an array of them).",
  };
  return {
    type: "object",
    required: ["files"],
    description: `Caller-supplied hashes and metadata only; never file contents. Body at most ${CASE_LIMITS.maxBodyBytes} bytes.`,
    properties: {
      case_id: { type: "string", maxLength: CASE_LIMITS.maxCaseIdLength },
      files: {
        type: "array",
        minItems: 1,
        maxItems: CASE_LIMITS.maxFiles,
        items: {
          type: "object",
          required: ["name", "sha256"],
          properties: {
            name: { type: "string", maxLength: CASE_LIMITS.maxNameLength },
            sha256: { type: "string", pattern: "^[0-9a-fA-F]{64}$" },
            size: { type: "integer", minimum: 0 },
            date: {
              type: "string",
              description: "YYYY-MM-DD or ISO 8601 date-time with zone.",
            },
            source: { type: "string", maxLength: CASE_LIMITS.maxSourceLength },
          },
        },
      },
      events: {
        type: "array",
        maxItems: CASE_LIMITS.maxEvents,
        items: {
          type: "object",
          required: ["date", "description"],
          properties: {
            date: { type: "string" },
            description: {
              type: "string",
              maxLength: CASE_LIMITS.maxTextLength,
            },
            file_ref: ref,
          },
        },
      },
      claims: {
        type: "array",
        maxItems: CASE_LIMITS.maxClaims,
        items: {
          type: "object",
          required: ["text", "file_refs"],
          properties: {
            text: { type: "string", maxLength: CASE_LIMITS.maxTextLength },
            file_refs: {
              type: "array",
              maxItems: CASE_LIMITS.maxRefsPerItem,
              items: { type: "string" },
            },
          },
        },
      },
    },
  };
}

/** Bazaar discovery: a real input example and its real output, like Drift Witness. */
export function caseManifestDiscovery(): X402BazaarExtension {
  return {
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "POST",
          bodyType: "json",
          body: caseManifestInputExample(),
        },
        output: { type: "json", example: caseManifestOutputExample() },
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
              body: caseManifestBodySchema(),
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
  } as X402BazaarExtension;
}
