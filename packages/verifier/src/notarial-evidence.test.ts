// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createNotarialEvidenceManifest,
  validateNotarialEvidenceManifest,
  verifyNotarialEvidenceInstrument,
} from "./notarial-evidence";

describe("notarized investigator affidavit evidence", () => {
  it("creates a minimal, non-identifying manifest for a Michigan jurat", async () => {
    const instrument = new TextEncoder().encode("signed investigator affidavit + jurat");
    const manifest = await createNotarialEvidenceManifest(instrument, "2026-12-10");
    expect(manifest).toMatchObject({
      jurisdiction: "US-MI",
      act_type: "jurat",
      act_date: "2026-12-10",
    });
    expect(manifest.notarized_instrument_sha256).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(JSON.stringify(manifest)).not.toMatch(/name|email|commission_number|statement/);
    expect(validateNotarialEvidenceManifest(manifest)).toEqual(manifest);
  });

  it("verifies exact bytes and detects a changed notarized instrument", async () => {
    const instrument = new TextEncoder().encode("final notarized affidavit");
    const manifest = await createNotarialEvidenceManifest(instrument, "2026-12-10");
    await expect(verifyNotarialEvidenceInstrument(manifest, instrument)).resolves.toEqual({
      valid: true,
    });
    await expect(
      verifyNotarialEvidenceInstrument(
        manifest,
        new TextEncoder().encode("altered affidavit")
      )
    ).resolves.toEqual({
      valid: false,
      reason: "notarial_instrument_digest_mismatch",
    });
  });

  it("requires a jurat for the investigator findings affidavit", async () => {
    const instrument = new TextEncoder().encode("affidavit");
    const manifest = await createNotarialEvidenceManifest(instrument, "2026-12-10");
    expect(() =>
      validateNotarialEvidenceManifest({ ...manifest, act_type: "acknowledgment" })
    ).toThrow("notarial_manifest.requires_jurat");
  });

  it("rejects extra fields that might disclose the notary or signer", async () => {
    const instrument = new TextEncoder().encode("affidavit");
    const manifest = await createNotarialEvidenceManifest(instrument, "2026-12-10");
    expect(() =>
      validateNotarialEvidenceManifest({ ...manifest, notary_name: "Not disclosed" })
    ).toThrow("notarial_manifest.unexpected_field:notary_name");
  });

  it("rejects impossible dates and non-Michigan jurisdictions", async () => {
    const instrument = new TextEncoder().encode("affidavit");
    const manifest = await createNotarialEvidenceManifest(instrument, "2026-12-10");
    expect(() =>
      validateNotarialEvidenceManifest({ ...manifest, act_date: "2026-02-31" })
    ).toThrow("notarial_manifest.act_date_invalid");
    expect(() =>
      validateNotarialEvidenceManifest({ ...manifest, jurisdiction: "US-OH" })
    ).toThrow("notarial_manifest.jurisdiction_unsupported");
  });
});
