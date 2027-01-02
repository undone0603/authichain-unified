import {
  analyzeFacePreservation,
  FACE_PRESERVATION_DEFAULTS,
} from "./geometry.js";
import {
  createMediaPipeFaceObservation,
  getMediaPipeDetectionConfidence,
} from "./mediapipe-adapter.js";

const VISION_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs";
const WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm";
const DETECTOR_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
const LANDMARKER_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
const MAX_IMAGE_EDGE = 8192;

let runtimePromise = null;

function thresholdRecord() {
  return {
    minDetectionConfidence: FACE_PRESERVATION_DEFAULTS.minDetectionConfidence,
    reviewAbsoluteDelta: FACE_PRESERVATION_DEFAULTS.reviewAbsoluteDelta,
    blockAbsoluteDelta: FACE_PRESERVATION_DEFAULTS.blockAbsoluteDelta,
    reviewRelativeChangePercent:
      FACE_PRESERVATION_DEFAULTS.reviewRelativeChangePercent,
    blockRelativeChangePercent:
      FACE_PRESERVATION_DEFAULTS.blockRelativeChangePercent,
    maxYawDeltaDegrees: FACE_PRESERVATION_DEFAULTS.maxPoseDeltaDegrees.yaw,
    maxPitchDeltaDegrees: FACE_PRESERVATION_DEFAULTS.maxPoseDeltaDegrees.pitch,
  };
}

async function digestText(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function loadRuntime() {
  if (runtimePromise) return runtimePromise;
  runtimePromise = (async () => {
    // Keep the pinned browser runtime external: the photo and image bitmaps
    // are never sent to jsDelivr or Google's model hosting endpoints.
    const vision = await import(/* webpackIgnore: true */ VISION_URL);
    const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
    const detector = await vision.FaceDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: DETECTOR_MODEL },
      runningMode: "IMAGE",
      minDetectionConfidence: 0.5,
      minSuppressionThreshold: 0.3,
    });

    const options = {
      baseOptions: { modelAssetPath: LANDMARKER_MODEL, delegate: "GPU" },
      runningMode: "IMAGE",
      numFaces: 1,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: true,
    };
    let landmarker;
    try {
      landmarker = await vision.FaceLandmarker.createFromOptions(fileset, options);
    } catch {
      landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
        ...options,
        baseOptions: { modelAssetPath: LANDMARKER_MODEL, delegate: "CPU" },
      });
    }
    return { detector, landmarker };
  })();

  try {
    return await runtimePromise;
  } catch (error) {
    runtimePromise = null;
    throw error;
  }
}

async function bitmapFromDataUrl(value, label) {
  if (typeof value !== "string" || !/^data:image\/(png|jpeg|webp);base64,/i.test(value)) {
    throw new Error(label + ": generated image is not a supported data URL.");
  }
  const response = await fetch(value);
  if (!response.ok) throw new Error(label + ": could not decode generated image.");
  const blob = await response.blob();
  if (blob.size > MAX_FILE_BYTES) throw new Error(label + ": image exceeds the 15 MB limit.");
  return createImageBitmap(blob);
}

function validateBitmap(bitmap, label) {
  if (
    bitmap.width > MAX_IMAGE_EDGE ||
    bitmap.height > MAX_IMAGE_EDGE ||
    bitmap.width * bitmap.height > MAX_IMAGE_PIXELS
  ) {
    throw new Error(label + ": image exceeds the 16 megapixel / 8192 px edge limit.");
  }
}

function observeOneFace(bitmap, label, detector, landmarker) {
  const detectionResult = detector.detect(bitmap);
  const detections = detectionResult?.detections ?? [];
  if (detections.length !== 1) {
    throw new Error(
      label + ": expected exactly one face; detected " + detections.length + ".",
    );
  }
  const confidence = getMediaPipeDetectionConfidence(detections[0]);
  if (confidence === null) {
    throw new Error(label + ": detector did not return a valid confidence.");
  }
  const landmarkResult = landmarker.detect(bitmap);
  return createMediaPipeFaceObservation(
    landmarkResult,
    confidence,
    bitmap.width / bitmap.height,
  );
}

function combineDecision(artwork, candidate) {
  const decisions = [artwork.decision, candidate.decision];
  if (decisions.includes("block")) return "block";
  if (decisions.includes("review")) return "review";
  if (decisions.includes("inconclusive")) return "inconclusive";
  return "pass";
}

function maximumChange(result, field) {
  if (!result?.changes?.length) return 0;
  return Math.max(...result.changes.map((change) => change[field]));
}

function buildReport({
  decision,
  reason,
  referenceDigest,
  artworkDigest,
  candidateDigest,
  referenceConfidence = null,
  artworkConfidence = null,
  candidateConfidence = null,
  artworkDecision = "inconclusive",
  candidateDecision = "inconclusive",
  maxArtworkChangePercent = null,
  maxCandidateChangePercent = null,
  maxArtworkChangeAbsolute = null,
  maxCandidateChangeAbsolute = null,
}) {
  return {
    schema: "AuthiChain Face Preservation Client Report v1",
    detector: "MediaPipe Tasks Vision",
    detectorVersion: "1.5.0",
    decision,
    reason: String(reason || "face_comparison_not_completed").slice(0, 300),
    analyzedAt: new Date().toISOString(),
    referenceDigest,
    artworkDigest,
    candidateDigest,
    referenceConfidence,
    artworkConfidence,
    candidateConfidence,
    artworkDecision,
    candidateDecision,
    maxArtworkChangePercent,
    maxCandidateChangePercent,
    maxArtworkChangeAbsolute,
    maxCandidateChangeAbsolute,
    thresholds: thresholdRecord(),
  };
}

/**
 * Runs local detection and geometry checks against both the uncomposited
 * portrait artwork and final QRON image. No pixels or landmarks are uploaded.
 * The returned report is a client assertion, not an independent attestation.
 */
export async function analyzeFacePreservationArtifacts({
  referenceFile,
  referenceDataUrl,
  artworkDataUrl,
  candidateDataUrl,
}) {
  const referenceDigestPromise = digestText(referenceDataUrl || "");
  const artworkDigestPromise = digestText(artworkDataUrl || "");
  const candidateDigestPromise = digestText(candidateDataUrl || "");
  const [referenceDigest, artworkDigest, candidateDigest] = await Promise.all([
    referenceDigestPromise,
    artworkDigestPromise,
    candidateDigestPromise,
  ]);

  let referenceBitmap = null;
  let artworkBitmap = null;
  let candidateBitmap = null;
  try {
    if (!(referenceFile instanceof File)) {
      throw new Error("Select a reference portrait first.");
    }
    if (referenceFile.size === 0 || referenceFile.size > MAX_FILE_BYTES) {
      throw new Error("Reference portrait must be between 1 byte and 15 MB.");
    }
    if (!["image/jpeg", "image/png", "image/webp"].includes(referenceFile.type)) {
      throw new Error("Reference portrait must be JPEG, PNG, or WebP.");
    }

    const [runtime, ref] = await Promise.all([
      loadRuntime(),
      createImageBitmap(referenceFile),
    ]);
    referenceBitmap = ref;
    artworkBitmap = await bitmapFromDataUrl(artworkDataUrl, "Artwork");
    candidateBitmap = await bitmapFromDataUrl(candidateDataUrl, "Final QRON");

    validateBitmap(referenceBitmap, "Reference portrait");
    validateBitmap(artworkBitmap, "Artwork");
    validateBitmap(candidateBitmap, "Final QRON");

    const reference = observeOneFace(
      referenceBitmap,
      "Reference portrait",
      runtime.detector,
      runtime.landmarker,
    );
    const artwork = observeOneFace(
      artworkBitmap,
      "Portrait artwork",
      runtime.detector,
      runtime.landmarker,
    );
    const candidate = observeOneFace(
      candidateBitmap,
      "Final QRON",
      runtime.detector,
      runtime.landmarker,
    );

    const artworkComparison = analyzeFacePreservation(reference, artwork);
    const candidateComparison = analyzeFacePreservation(reference, candidate);
    const decision = combineDecision(artworkComparison, candidateComparison);

    return buildReport({
      decision,
      reason:
        "artwork=" +
        artworkComparison.reason +
        "; final=" +
        candidateComparison.reason,
      referenceDigest,
      artworkDigest,
      candidateDigest,
      referenceConfidence: reference.confidence,
      artworkConfidence: artwork.confidence,
      candidateConfidence: candidate.confidence,
      artworkDecision: artworkComparison.decision,
      candidateDecision: candidateComparison.decision,
      maxArtworkChangePercent: maximumChange(artworkComparison, "relativeChangePercent"),
      maxCandidateChangePercent: maximumChange(candidateComparison, "relativeChangePercent"),
      maxArtworkChangeAbsolute: maximumChange(artworkComparison, "absoluteDelta"),
      maxCandidateChangeAbsolute: maximumChange(candidateComparison, "absoluteDelta"),
    });
  } catch (error) {
    return buildReport({
      decision: "inconclusive",
      reason: error instanceof Error ? error.message : String(error),
      referenceDigest,
      artworkDigest,
      candidateDigest,
    });
  } finally {
    referenceBitmap?.close?.();
    artworkBitmap?.close?.();
    candidateBitmap?.close?.();
  }
}
