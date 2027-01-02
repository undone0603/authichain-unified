import type { VerificationReport } from "./types";

type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("report_contains_non_finite_number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new Error("report_contains_non_json_value");
}

export function canonicalizeVerificationReport(
  report: VerificationReport
): string {
  return canonicalJson(report as unknown as JsonValue);
}

export async function digestVerificationReport(
  report: VerificationReport,
  subtle?: SubtleCrypto
): Promise<`sha256:${string}`> {
  const cryptoSubtle = subtle ?? globalThis.crypto?.subtle;
  if (!cryptoSubtle) throw new Error("webcrypto_subtle_unavailable");
  const bytes = new TextEncoder().encode(
    canonicalizeVerificationReport(report)
  );
  const digest = await cryptoSubtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return `sha256:${hex}`;
}
