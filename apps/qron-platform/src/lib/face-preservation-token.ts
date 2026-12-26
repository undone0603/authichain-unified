import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

export const FACE_PRESERVATION_REPORT_SCHEMA =
  "AuthiChain Face Preservation Client Report v1" as const;
export const FACE_PRESERVATION_DETECTOR = "MediaPipe Tasks Vision" as const;
export const FACE_PRESERVATION_DETECTOR_VERSION = "1.5.0" as const;
export const FACE_PRESERVATION_TOKEN_TTL_MS = 10 * 60 * 1000;

export interface PendingFacePreservationToken {
  version: 1;
  userId: string;
  qronId: string;
  targetUrl: string;
  prompt: string;
  presetId: string | null;
  mode: string;
  referenceDigest: string;
  artworkDigest: string;
  candidateDigest: string;
  expiresAt: number;
}

export interface FacePreservationClientReport {
  schema: typeof FACE_PRESERVATION_REPORT_SCHEMA;
  detector: typeof FACE_PRESERVATION_DETECTOR;
  detectorVersion: typeof FACE_PRESERVATION_DETECTOR_VERSION;
  decision: "pass" | "review" | "block" | "inconclusive";
  reason: string;
  analyzedAt: string;
  referenceDigest: string;
  artworkDigest: string;
  candidateDigest: string;
  referenceConfidence: number | null;
  artworkConfidence: number | null;
  candidateConfidence: number | null;
  artworkDecision: "pass" | "review" | "block" | "inconclusive";
  candidateDecision: "pass" | "review" | "block" | "inconclusive";
  maxArtworkChangePercent: number | null;
  maxCandidateChangePercent: number | null;
  maxArtworkChangeAbsolute: number | null;
  maxCandidateChangeAbsolute: number | null;
  thresholds: {
    minDetectionConfidence: number;
    reviewAbsoluteDelta: number;
    blockAbsoluteDelta: number;
    reviewRelativeChangePercent: number;
    blockRelativeChangePercent: number;
    maxYawDeltaDegrees: number;
    maxPitchDeltaDegrees: number;
  };
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function fromBase64url(value: string): Buffer {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, "base64");
}

function encryptionKey(secret: string): Buffer {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("Face-preservation token secret is unavailable.");
  }
  return createHash("sha256").update(secret, "utf8").digest();
}

/** Encrypt the pending context so the browser cannot inspect its source digest or generation metadata. */
export function createFacePreservationToken(
  payload: PendingFacePreservationToken,
  secret: string,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map(base64url).join(".");
}

export function readFacePreservationToken(
  token: string,
  secret: string,
): PendingFacePreservationToken | null {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const [iv, tag, ciphertext] = parts.map(fromBase64url);
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
      return null;
    }
    const decipher = createDecipheriv(
      "aes-256-gcm",
      encryptionKey(secret),
      iv,
    );
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    const payload = JSON.parse(plaintext) as PendingFacePreservationToken;
    if (
      payload.version !== 1 ||
      typeof payload.userId !== "string" ||
      typeof payload.qronId !== "string" ||
      typeof payload.targetUrl !== "string" ||
      typeof payload.prompt !== "string" ||
      typeof payload.mode !== "string" ||
      !Number.isFinite(payload.expiresAt) ||
      !/^[a-f0-9]{64}$/.test(payload.referenceDigest) ||
      !/^[a-f0-9]{64}$/.test(payload.artworkDigest) ||
      !/^[a-f0-9]{64}$/.test(payload.candidateDigest)
    ) {
      return null;
    }
    if (payload.expiresAt <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function validateFacePreservationReport(
  input: unknown,
  token: PendingFacePreservationToken,
): FacePreservationClientReport | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const report = input as Record<string, unknown>;
  if (
    report.schema !== FACE_PRESERVATION_REPORT_SCHEMA ||
    report.detector !== FACE_PRESERVATION_DETECTOR ||
    report.detectorVersion !== FACE_PRESERVATION_DETECTOR_VERSION ||
    report.decision !== "pass" ||
    report.artworkDecision !== "pass" ||
    report.candidateDecision !== "pass" ||
    report.referenceDigest !== token.referenceDigest ||
    report.artworkDigest !== token.artworkDigest ||
    report.candidateDigest !== token.candidateDigest ||
    typeof report.analyzedAt !== "string" ||
    !Number.isFinite(Date.parse(report.analyzedAt)) ||
    Date.parse(report.analyzedAt) > Date.now() + 60_000 ||
    Date.now() - Date.parse(report.analyzedAt) > FACE_PRESERVATION_TOKEN_TTL_MS ||
    typeof report.reason !== "string" ||
    report.reason.length > 300
  ) {
    return null;
  }

  for (const key of [
    "referenceConfidence",
    "artworkConfidence",
    "candidateConfidence",
  ]) {
    const value = report[key];
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0.65 ||
      value > 1
    ) {
      return null;
    }
  }

  const thresholds = report.thresholds;
  if (!thresholds || typeof thresholds !== "object" || Array.isArray(thresholds)) {
    return null;
  }
  const t = thresholds as Record<string, unknown>;
  const expected = {
    minDetectionConfidence: 0.65,
    reviewAbsoluteDelta: 0.025,
    blockAbsoluteDelta: 0.06,
    reviewRelativeChangePercent: 15,
    blockRelativeChangePercent: 30,
    maxYawDeltaDegrees: 7,
    maxPitchDeltaDegrees: 7,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (t[key] !== value) return null;
  }

  const maxArtworkChangePercent = report.maxArtworkChangePercent;
  const maxCandidateChangePercent = report.maxCandidateChangePercent;
  const maxArtworkChangeAbsolute = report.maxArtworkChangeAbsolute;
  const maxCandidateChangeAbsolute = report.maxCandidateChangeAbsolute;
  if (
    typeof maxArtworkChangePercent !== "number" ||
    !Number.isFinite(maxArtworkChangePercent) ||
    maxArtworkChangePercent < 0 ||
    maxArtworkChangePercent >= expected.reviewRelativeChangePercent ||
    typeof maxCandidateChangePercent !== "number" ||
    !Number.isFinite(maxCandidateChangePercent) ||
    maxCandidateChangePercent < 0 ||
    maxCandidateChangePercent >= expected.reviewRelativeChangePercent ||
    typeof maxArtworkChangeAbsolute !== "number" ||
    !Number.isFinite(maxArtworkChangeAbsolute) ||
    maxArtworkChangeAbsolute < 0 ||
    maxArtworkChangeAbsolute >= expected.reviewAbsoluteDelta ||
    typeof maxCandidateChangeAbsolute !== "number" ||
    !Number.isFinite(maxCandidateChangeAbsolute) ||
    maxCandidateChangeAbsolute < 0 ||
    maxCandidateChangeAbsolute >= expected.reviewAbsoluteDelta
  ) {
    return null;
  }

  return {
    schema: FACE_PRESERVATION_REPORT_SCHEMA,
    detector: FACE_PRESERVATION_DETECTOR,
    detectorVersion: FACE_PRESERVATION_DETECTOR_VERSION,
    decision: "pass",
    reason: report.reason,
    analyzedAt: report.analyzedAt,
    referenceDigest: token.referenceDigest,
    artworkDigest: token.artworkDigest,
    candidateDigest: token.candidateDigest,
    referenceConfidence: report.referenceConfidence as number,
    artworkConfidence: report.artworkConfidence as number,
    candidateConfidence: report.candidateConfidence as number,
    artworkDecision: "pass",
    candidateDecision: "pass",
    maxArtworkChangePercent,
    maxCandidateChangePercent,
    maxArtworkChangeAbsolute,
    maxCandidateChangeAbsolute,
    thresholds: expected,
  };
}
