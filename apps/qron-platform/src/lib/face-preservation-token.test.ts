import { describe, expect, it } from "vitest";
import {
  createFacePreservationToken,
  FACE_PRESERVATION_DETECTOR,
  FACE_PRESERVATION_DETECTOR_VERSION,
  FACE_PRESERVATION_REPORT_SCHEMA,
  readFacePreservationToken,
  sha256Text,
  validateFacePreservationReport,
  type PendingFacePreservationToken,
} from "./face-preservation-token";

const SECRET = "synthetic-test-secret-that-is-at-least-thirty-two-bytes";
const REFERENCE_DATA_URL = "data:image/png;base64,c3ludGhldGljLXJlZmVyZW5jZQ==";
const ARTWORK_DATA_URL = "data:image/png;base64,c3ludGhldGljLWFydHdvcms=";
const CANDIDATE_DATA_URL = "data:image/png;base64,c3ludGhldGljLWNhbmRpZGF0ZQ==";

function pendingPayload(): PendingFacePreservationToken {
  return {
    version: 1,
    userId: "00000000-0000-4000-8000-000000000001",
    qronId: "00000000-0000-4000-8000-000000000002",
    targetUrl: "https://example.com/item/123",
    prompt: "Synthetic portrait composition fixture",
    presetId: "static-portal",
    mode: "static",
    referenceDigest: sha256Text(REFERENCE_DATA_URL),
    artworkDigest: sha256Text(ARTWORK_DATA_URL),
    candidateDigest: sha256Text(CANDIDATE_DATA_URL),
    expiresAt: Date.now() + 5 * 60 * 1000,
  };
}

function passingReport(token: PendingFacePreservationToken) {
  return {
    schema: FACE_PRESERVATION_REPORT_SCHEMA,
    detector: FACE_PRESERVATION_DETECTOR,
    detectorVersion: FACE_PRESERVATION_DETECTOR_VERSION,
    decision: "pass",
    reason: "artwork=facial_geometry_within_configured_tolerance; final=facial_geometry_within_configured_tolerance",
    analyzedAt: new Date().toISOString(),
    referenceDigest: token.referenceDigest,
    artworkDigest: token.artworkDigest,
    candidateDigest: token.candidateDigest,
    referenceConfidence: 0.98,
    artworkConfidence: 0.97,
    candidateConfidence: 0.96,
    artworkDecision: "pass",
    candidateDecision: "pass",
    maxArtworkChangePercent: 4.2,
    maxCandidateChangePercent: 5.1,
    maxArtworkChangeAbsolute: 0.008,
    maxCandidateChangeAbsolute: 0.011,
    thresholds: {
      minDetectionConfidence: 0.65,
      reviewAbsoluteDelta: 0.025,
      blockAbsoluteDelta: 0.06,
      reviewRelativeChangePercent: 15,
      blockRelativeChangePercent: 30,
      maxYawDeltaDegrees: 7,
      maxPitchDeltaDegrees: 7,
    },
  };
}

describe("face-preservation pending tokens", () => {
  it("encrypts and decrypts the pending generation context", () => {
    const payload = pendingPayload();
    const token = createFacePreservationToken(payload, SECRET);
    expect(token.split(".")).toHaveLength(3);
    expect(token).not.toContain(payload.userId);
    expect(readFacePreservationToken(token, SECRET)).toEqual(payload);
  });

  it("rejects a modified token and the wrong secret", () => {
    const token = createFacePreservationToken(pendingPayload(), SECRET);
    const modified = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect(readFacePreservationToken(modified, SECRET)).toBeNull();
    expect(readFacePreservationToken(token, "incorrect-secret-which-is-long-enough-to-be-a-key")).toBeNull();
  });

  it("rejects expired tokens", () => {
    const payload = pendingPayload();
    payload.expiresAt = Date.now() - 1;
    const token = createFacePreservationToken(payload, SECRET);
    expect(readFacePreservationToken(token, SECRET)).toBeNull();
  });

  it("rejects short encryption secrets", () => {
    expect(() =>
      createFacePreservationToken(pendingPayload(), "too-short"),
    ).toThrow(/secret is unavailable/i);
  });
});

describe("face-preservation client report acceptance", () => {
  it("accepts a recent pass whose artifact digests match the encrypted token", () => {
    const payload = pendingPayload();
    const accepted = validateFacePreservationReport(
      passingReport(payload),
      payload,
    );
    expect(accepted?.decision).toBe("pass");
    expect(accepted?.referenceDigest).toBe(payload.referenceDigest);
    expect(accepted?.candidateDigest).toBe(payload.candidateDigest);
    expect(accepted?.maxCandidateChangeAbsolute).toBe(0.011);
  });

  it("rejects non-pass, review, block, and inconclusive outcomes", () => {
    const payload = pendingPayload();
    for (const decision of ["review", "block", "inconclusive"]) {
      const report = { ...passingReport(payload), decision };
      expect(validateFacePreservationReport(report, payload)).toBeNull();
    }
    const artworkHeld = {
      ...passingReport(payload),
      artworkDecision: "review",
    };
    expect(validateFacePreservationReport(artworkHeld, payload)).toBeNull();
  });

  it("rejects altered or mismatched artifact digests", () => {
    const payload = pendingPayload();
    expect(
      validateFacePreservationReport(
        { ...passingReport(payload), candidateDigest: "0".repeat(64) },
        payload,
      ),
    ).toBeNull();
    expect(
      validateFacePreservationReport(
        { ...passingReport(payload), referenceDigest: "0".repeat(64) },
        payload,
      ),
    ).toBeNull();
  });

  it("rejects detector confidence below the configured minimum", () => {
    const payload = pendingPayload();
    const report = { ...passingReport(payload), candidateConfidence: 0.64 };
    expect(validateFacePreservationReport(report, payload)).toBeNull();
  });

  it("rejects relative or absolute changes at or above review thresholds", () => {
    const payload = pendingPayload();
    expect(
      validateFacePreservationReport(
        { ...passingReport(payload), maxArtworkChangePercent: 15 },
        payload,
      ),
    ).toBeNull();
    expect(
      validateFacePreservationReport(
        { ...passingReport(payload), maxCandidateChangeAbsolute: 0.025 },
        payload,
      ),
    ).toBeNull();
  });

  it("rejects altered threshold settings and stale reports", () => {
    const payload = pendingPayload();
    expect(
      validateFacePreservationReport(
        {
          ...passingReport(payload),
          thresholds: {
            ...passingReport(payload).thresholds,
            reviewRelativeChangePercent: 20,
          },
        },
        payload,
      ),
    ).toBeNull();
    expect(
      validateFacePreservationReport(
        {
          ...passingReport(payload),
          analyzedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString(),
        },
        payload,
      ),
    ).toBeNull();
  });

  it("rejects missing or malformed report data", () => {
    const payload = pendingPayload();
    expect(validateFacePreservationReport(null, payload)).toBeNull();
    expect(validateFacePreservationReport([], payload)).toBeNull();
    expect(
      validateFacePreservationReport(
        { ...passingReport(payload), referenceConfidence: null },
        payload,
      ),
    ).toBeNull();
  });
});
