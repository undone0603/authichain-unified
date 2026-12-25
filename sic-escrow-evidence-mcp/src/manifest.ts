import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { keccak256, toBytes, type Hex } from "viem";

/**
 * SIC evidence manifest, schema "sic-evidence-manifest/v1".
 *
 * The worker hashes every delivered file with SHA-256 and lists them in a manifest. The manifest's
 * canonical JSON text is what the worker submits through `sic_submit`, so the escrow stores
 * keccak256(manifest text) as the task's resultHash. Before calling `sic_accept`, the poster checks:
 *   1. keccak256(received manifest text) equals the on-chain resultHash,
 *   2. the manifest names this chain, escrow, task id and on-chain specHash,
 *   3. every delivered file's SHA-256 and byte length match the manifest.
 * Any failure means the poster does not accept.
 *
 * This is a consistency check between what was submitted on-chain and what was delivered off-chain.
 * It does not judge the quality of the work and is not a security guarantee.
 */

export const MANIFEST_SCHEMA = "sic-evidence-manifest/v1";

export type ManifestFile = { path: string; bytes: number; sha256: string };

export type EvidenceManifest = {
  schema: typeof MANIFEST_SCHEMA;
  chainId: number;
  escrow: string;
  taskId: string;
  specHash: string;
  files: ManifestFile[];
};

export type TaskBinding = { chainId: number; escrow: string; taskId: string; specHash: string };

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Deterministic JSON: object keys sorted, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function safeRelative(rel: string): string {
  const normal = path.posix.normalize(rel.replaceAll("\\", "/"));
  if (normal.startsWith("../") || normal === ".." || path.posix.isAbsolute(normal)) {
    throw new Error(`Manifest path escapes the delivery folder: ${rel}`);
  }
  return normal;
}

export function buildManifest(binding: TaskBinding, dir: string, files: string[]): EvidenceManifest {
  const entries = files
    .map((rel) => {
      const clean = safeRelative(rel);
      const data = readFileSync(path.join(dir, clean));
      return { path: clean, bytes: data.length, sha256: sha256Hex(data) };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  return {
    schema: MANIFEST_SCHEMA,
    chainId: binding.chainId,
    escrow: binding.escrow.toLowerCase(),
    taskId: binding.taskId,
    specHash: binding.specHash.toLowerCase(),
    files: entries,
  };
}

export function manifestText(manifest: EvidenceManifest): string {
  return canonicalJson(manifest);
}

/** The hash sic-escrow-mcp stores for a UTF-8 result (keccak256 of the text bytes). */
export function onChainResultHash(text: string): Hex {
  return keccak256(toBytes(text));
}

export type VerifyResult = { ok: boolean; checks: { name: string; ok: boolean; detail: string }[] };

export function verifyDelivery(input: {
  manifestText: string;
  onChainResultHash: string;
  binding: TaskBinding;
  dir: string;
}): VerifyResult {
  const checks: VerifyResult["checks"] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  const computed = onChainResultHash(input.manifestText);
  add(
    "manifest keccak256 == on-chain resultHash",
    computed.toLowerCase() === input.onChainResultHash.toLowerCase(),
    `computed ${computed}, on-chain ${input.onChainResultHash}`,
  );

  let manifest: EvidenceManifest | null = null;
  try {
    manifest = JSON.parse(input.manifestText) as EvidenceManifest;
  } catch {
    add("manifest parses as JSON", false, "invalid JSON");
  }
  if (manifest) {
    add("manifest schema", manifest.schema === MANIFEST_SCHEMA, String(manifest.schema));
    add(
      "manifest is bound to this task",
      manifest.chainId === input.binding.chainId &&
        String(manifest.escrow).toLowerCase() === input.binding.escrow.toLowerCase() &&
        String(manifest.taskId) === input.binding.taskId &&
        String(manifest.specHash).toLowerCase() === input.binding.specHash.toLowerCase(),
      `chain ${manifest.chainId}, task ${manifest.taskId}, specHash ${manifest.specHash}`,
    );
    const files = Array.isArray(manifest.files) ? manifest.files : [];
    add("manifest lists at least one file", files.length > 0, `${files.length} file(s)`);
    for (const entry of files) {
      let data: Buffer;
      try {
        data = readFileSync(path.join(input.dir, safeRelative(entry.path)));
      } catch (error) {
        add(`file ${entry.path}`, false, `missing or unreadable: ${(error as Error).message}`);
        continue;
      }
      const actual = sha256Hex(data);
      add(
        `file ${entry.path} sha256`,
        actual === entry.sha256 && data.length === entry.bytes,
        actual === entry.sha256 && data.length === entry.bytes
          ? `${actual} (${data.length} bytes)`
          : `expected ${entry.sha256} (${entry.bytes} bytes), got ${actual} (${data.length} bytes)`,
      );
    }
  }
  return { ok: checks.length > 0 && checks.every((check) => check.ok), checks };
}
