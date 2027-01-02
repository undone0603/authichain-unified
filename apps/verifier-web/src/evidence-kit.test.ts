// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  computeEvidencePackDigest,
  createEvidencePack,
  MAX_ARTIFACT_COUNT,
  validateEvidencePackManifestJSON,
  validateEvidencePackPath,
  verifyEvidencePack,
  type EvidencePackArtifact,
} from "./evidence-kit";

function selectedFile(name: string, value: string) {
  const blob = new Blob([value], { type: "text/plain" });
  return {
    name,
    size: blob.size,
    type: blob.type,
    arrayBuffer: () => blob.arrayBuffer(),
  };
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function replaceAndUpdateStoredZipEntry(
  input: Uint8Array,
  original: string,
  replacement: string
): Uint8Array {
  const bytes = new Uint8Array(input);
  const needle = new TextEncoder().encode(original);
  const next = new TextEncoder().encode(replacement);
  if (needle.length !== next.length) throw new Error("Replacement must preserve the byte length.");
  let dataOffset = -1;
  outer: for (let i = 0; i <= bytes.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) if (bytes[i + j] !== needle[j]) continue outer;
    dataOffset = i;
    break;
  }
  if (dataOffset < 0) throw new Error("Stored payload not found.");
  bytes.set(next, dataOffset);
  const view = new DataView(bytes.buffer);
  const crc = crc32(next);
  const localOffset = dataOffset - 30 - new TextEncoder().encode("artifacts/0001-receipt.txt").length;
  // The first artifact follows manifest.json and artifacts/, so locate the
  // matching local header by searching backward from its data offset.
  let header = localOffset;
  while (header >= 0 && view.getUint32(header, true) !== 0x04034b50) header -= 1;
  if (header < 0) throw new Error("Local ZIP header not found.");
  view.setUint32(header + 14, crc, true);

  let central = -1;
  for (let i = 0; i < bytes.length - 4; i += 1) {
    if (view.getUint32(i, true) === 0x02014b50) {
      const nameLength = view.getUint16(i + 28, true);
      const extraLength = view.getUint16(i + 30, true);
      const commentLength = view.getUint16(i + 32, true);
      const name = new TextDecoder().decode(bytes.subarray(i + 46, i + 46 + nameLength));
      if (name === "artifacts/0001-receipt.txt") central = i;
      i += 46 + nameLength + extraLength + commentLength - 1;
    }
  }
  if (central < 0) throw new Error("Central ZIP header not found.");
  view.setUint32(central + 16, crc, true);
  return bytes;
}

describe("Evidence Pack v1 browser companion", () => {
  it("matches the published v1 single-artifact pack_digest vector", async () => {
    const artifacts: EvidencePackArtifact[] = [{
      type: "embedded",
      path: "artifacts/test.json",
      digest: `sha256:${"1".repeat(64)}`,
      size: 100,
    }];
    await expect(computeEvidencePackDigest(artifacts)).resolves.toBe(
      "sha256:3af35ccc5210c4cb2cdc29a4f45ee29dc64d1ad5cb3d1c3ae1290d4fb4224e94"
    );
  });

  it("creates an .epack and verifies embedded artifact bytes and pack digest", async () => {
    const created = await createEvidencePack(
      [selectedFile("receipt.txt", "example receipt contents")],
      {
        title: "Repair receipt",
        subject: "ORDER-123",
        description: "The seller says this repair was completed.",
      },
      new Date("2026-12-20T12:00:00.000Z")
    );

    expect(created.packDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(created.manifest.spec_version).toBe("1.0");
    expect(created.manifest.artifacts).toHaveLength(2);
    expect(created.blob.type).toBe("application/zip");

    const result = await verifyEvidencePack(await created.blob.arrayBuffer(), "evidence.epack", created.packDigest);
    expect(result.status).toBe("VALID");
    expect(result.conformanceClaim).toBe("NOT_CLAIMED");
    expect(result.externallyPinnedDigest).toBe("MATCH");
    expect(result.artifactCount).toBe(2);
    expect(result.attestationStatus).toBe("NOT_PRESENT");
  });

  it("detects an altered file even when ZIP CRC values are recomputed", async () => {
    const created = await createEvidencePack(
      [selectedFile("receipt.txt", "original receipt content")],
      { title: "", subject: "", description: "" },
      new Date("2026-12-20T12:00:00.000Z")
    );
    const bytes = new Uint8Array(await created.blob.arrayBuffer());
    const tampered = replaceAndUpdateStoredZipEntry(bytes, "original receipt content", "attacker changed content");
    const result = await verifyEvidencePack(tampered, "evidence.epack");
    expect(result.status).toBe("INVALID");
    expect(result.issues.some((issue) => issue.includes("SHA-256 mismatch"))).toBe(true);
  });

  it("rejects duplicate JSON keys before parsing the manifest", () => {
    const manifest = `{"spec_version":"1.0","stream":"a","generated_at":"2026-12-20T12:00:00Z","pack_digest":"sha256:${"0".repeat(64)}","sources":[],"artifacts":[],"stream":"attacker-replacement"}`;
    expect(() => validateEvidencePackManifestJSON(manifest)).toThrow(/duplicate object keys/i);
  });

  it("rejects invalid and cross-platform-dangerous paths", () => {
    expect(validateEvidencePackPath("artifacts/../secret.txt")).toBe("invalid_segment");
    expect(validateEvidencePackPath("artifacts/CON.txt")).toBe("reserved_name");
    expect(validateEvidencePackPath("artifacts/file\\name.txt")).toBe("invalid_character");
    expect(validateEvidencePackPath("artifacts/receipt:stream.txt")).toBe("invalid_character");
    expect(validateEvidencePackPath("artifacts/receipt?.txt")).toBe("invalid_character");
    expect(validateEvidencePackPath("artifacts/cafe\u0301.txt")).toBe("not_nfc");
    expect(validateEvidencePackPath("artifacts/receipt.txt")).toBeNull();
  });

  it("rejects an externally supplied pack digest mismatch", async () => {
    const created = await createEvidencePack(
      [selectedFile("note.txt", "hello")],
      { title: "", subject: "", description: "" },
      new Date("2026-12-20T12:00:00.000Z")
    );
    const result = await verifyEvidencePack(await created.blob.arrayBuffer(), "evidence.epack", `sha256:${"0".repeat(64)}`);
    expect(result.status).toBe("INVALID");
    expect(result.externallyPinnedDigest).toBe("MISMATCH");
  });

  it("enforces the browser artifact count ceiling", async () => {
    const file = selectedFile("same.txt", "x");
    await expect(
      createEvidencePack(
        Array.from({ length: MAX_ARTIFACT_COUNT + 1 }, () => file),
        { title: "", subject: "", description: "" }
      )
    ).rejects.toThrow(/no more than/i);
  });
});
