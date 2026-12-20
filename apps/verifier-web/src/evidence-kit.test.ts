// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createEvidenceKit,
  createEvidenceSigningIdentity,
  importEvidenceSigningIdentity,
  MAX_EVIDENCE_FILES,
  verifyEvidenceKit,
  type EvidenceFile,
} from "./evidence-kit";

function evidenceFile(name: string, content: string): EvidenceFile {
  const blob = new Blob([content], { type: "text/plain" });
  return {
    name,
    size: blob.size,
    type: blob.type,
    lastModified: Date.parse("2026-12-20T00:00:00.000Z"),
    arrayBuffer: () => blob.arrayBuffer(),
  };
}

describe("Open Product Evidence Kit", () => {
  it("creates a standard ZIP whose evidence files match its SHA-256 manifest", async () => {
    const identity = await createEvidenceSigningIdentity();
    const created = await createEvidenceKit(
      [evidenceFile("lab-report.txt", "sample evidence")],
      {
        title: "Example kit",
        subject: "ITEM-123",
        claim: "This is a statement supplied by the user.",
        source: "Example supplier",
      },
      identity,
      new Date("2026-12-20T12:00:00.000Z")
    );

    expect(created.bundleSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.manifest.files).toHaveLength(1);
    expect(created.manifest.files[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.manifest.limitations.join(" ")).toMatch(/does not prove/i);

    const result = await verifyEvidenceKit(await created.blob.arrayBuffer());
    expect(result.status).toBe("MATCH");
    expect(result.signatureStatus).toBe("VALID_UNPINNED_KEY");
    expect(result.fileCount).toBe(1);
    const pinned = await verifyEvidenceKit(await created.blob.arrayBuffer(), identity.fingerprint);
    expect(pinned.signatureStatus).toBe("VALID_TRUSTED_KEY");
    const wrongPin = await verifyEvidenceKit(await created.blob.arrayBuffer(), "00".repeat(32));
    expect(wrongPin.signatureStatus).toBe("KEY_FINGERPRINT_MISMATCH");
    expect(result.bundleSha256).toBe(created.bundleSha256);
    expect(result.issues).toEqual([]);
  });

  it("rejects a corrupted ZIP payload instead of reporting a match", async () => {
    const created = await createEvidenceKit(
      [evidenceFile("receipt.txt", "original file bytes")],
      { title: "Corruption test", subject: "", claim: "", source: "" },
      await createEvidenceSigningIdentity()
    );
    const bytes = new Uint8Array(await created.blob.arrayBuffer());
    const needle = new TextEncoder().encode("original file bytes");
    let offset = -1;
    outer: for (let i = 0; i <= bytes.length - needle.length; i += 1) {
      for (let j = 0; j < needle.length; j += 1) {
        if (bytes[i + j] !== needle[j]) continue outer;
      }
      offset = i;
      break;
    }
    expect(offset).toBeGreaterThanOrEqual(0);
    bytes[offset] ^= 0x01;
    await expect(verifyEvidenceKit(bytes)).rejects.toThrow(/checksum/i);
  });

  it("refuses an empty kit", async () => {
    await expect(
      createEvidenceKit([], { title: "", subject: "", claim: "", source: "" }, await createEvidenceSigningIdentity())
    ).rejects.toThrow(/at least one/i);
  });


  it("imports a saved signing key and proves the private/public pair matches", async () => {
    const identity = await createEvidenceSigningIdentity();
    const imported = await importEvidenceSigningIdentity(identity.privateKeyFile);
    expect(imported.fingerprint).toBe(identity.fingerprint);
  });

  it("does not trust a replacement bundle signed with an attacker's new key", async () => {
    const recipientTrustedIdentity = await createEvidenceSigningIdentity();
    const attackerIdentity = await createEvidenceSigningIdentity();
    const replacement = await createEvidenceKit(
      [evidenceFile("altered-receipt.txt", "attacker-created replacement")],
      {
        title: "Replacement bundle",
        subject: "ITEM-123",
        claim: "A substituted claim",
        source: "Untrusted source",
      },
      attackerIdentity
    );
    const result = await verifyEvidenceKit(
      await replacement.blob.arrayBuffer(),
      recipientTrustedIdentity.fingerprint
    );
    expect(result.status).toBe("MATCH");
    expect(result.signatureStatus).toBe("KEY_FINGERPRINT_MISMATCH");
  });

  it("enforces the maximum file count", async () => {
    const file = evidenceFile("one.txt", "x");
    await expect(
      createEvidenceKit(
        Array.from({ length: MAX_EVIDENCE_FILES + 1 }, () => file),
        { title: "", subject: "", claim: "", source: "" },
        await createEvidenceSigningIdentity()
      )
    ).rejects.toThrow(/no more than/i);
  });
});
