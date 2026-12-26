import {
  FaceDetector,
  FaceLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs";

import { analyzeFacePreservation } from "./geometry.js";

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm";
const DETECTOR_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
const LANDMARKER_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const MAX_FILE_BYTES = 15 * 1024 * 1024;

const referenceInput = document.getElementById("reference");
const candidateInput = document.getElementById("candidate");
const analyzeButton = document.getElementById("analyze");
const statusNode = document.getElementById("status");
const resultNode = document.getElementById("result");
const decisionNode = document.getElementById("decision");
const decisionTag = document.getElementById("decisionTag");
const decisionTitle = document.getElementById("decisionTitle");
const decisionText = document.getElementById("decisionText");
const changesPanel = document.getElementById("changesPanel");
const changesBody = document.getElementById("changes");

const fileState = { reference: null, candidate: null };
const objectUrls = new Map();
let detector = null;
let landmarker = null;
let runtimePromise = null;

const FEATURE_LABELS = {
  face_height_to_width: "Face height / width",
  interocular_to_face_width: "Eye spacing",
  left_eye_width_to_face_width: "Left eye width",
  right_eye_width_to_face_width: "Right eye width",
  left_eye_opening_to_width: "Left eye opening",
  right_eye_opening_to_width: "Right eye opening",
  eye_level_skew_to_face_width: "Eye-level alignment",
  nose_width_to_face_width: "Nose width",
  nose_length_to_face_width: "Nose length",
  nose_tip_horizontal_offset: "Nose horizontal placement",
  nose_tip_vertical_position: "Nose vertical placement",
  mouth_width_to_face_width: "Mouth width",
  mouth_opening_to_face_width: "Mouth opening",
  mouth_center_horizontal_offset: "Mouth horizontal placement",
  mouth_center_vertical_position: "Mouth vertical placement",
  chin_vertical_position: "Chin placement",
};

function setStatus(message) {
  statusNode.textContent = message;
}

function updateAnalyzeButton() {
  analyzeButton.disabled = !(fileState.reference && fileState.candidate);
}

function setPreview(key, file) {
  const preview = document.getElementById(key + "Preview");
  const drop = document.getElementById(key + "Drop");
  const previousUrl = objectUrls.get(key);
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  if (!file) {
    objectUrls.delete(key);
    preview.removeAttribute("src");
    drop.classList.remove("has-image");
    return;
  }
  const url = URL.createObjectURL(file);
  objectUrls.set(key, url);
  preview.src = url;
  drop.classList.add("has-image");
}

function onFileSelected(key, input) {
  const file = input.files && input.files[0];
  if (!file) {
    fileState[key] = null;
    setPreview(key, null);
    updateAnalyzeButton();
    return;
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    input.value = "";
    fileState[key] = null;
    setPreview(key, null);
    setStatus("Use a JPEG, PNG, or WebP image.");
    updateAnalyzeButton();
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    input.value = "";
    fileState[key] = null;
    setPreview(key, null);
    setStatus("Each image must be 15 MB or smaller.");
    updateAnalyzeButton();
    return;
  }
  fileState[key] = file;
  setPreview(key, file);
  resultNode.style.display = "none";
  setStatus("Images selected. Analysis runs locally in your browser.");
  updateAnalyzeButton();
}

referenceInput.addEventListener("change", () => onFileSelected("reference", referenceInput));
candidateInput.addEventListener("change", () => onFileSelected("candidate", candidateInput));

async function initializeVision() {
  if (runtimePromise) return runtimePromise;
  runtimePromise = (async () => {
    setStatus("Loading browser-based vision model and detector…");
    const vision = await FilesetResolver.forVisionTasks(WASM_URL);
    detector = await FaceDetector.createFromOptions(vision, {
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
    try {
      landmarker = await FaceLandmarker.createFromOptions(vision, options);
    } catch (gpuError) {
      landmarker = await FaceLandmarker.createFromOptions(vision, {
        ...options,
        baseOptions: { modelAssetPath: LANDMARKER_MODEL, delegate: "CPU" },
      });
    }
    return true;
  })();
  try {
    return await runtimePromise;
  } catch (error) {
    runtimePromise = null;
    detector = null;
    landmarker = null;
    throw error;
  }
}

function matrixCell(matrix, row, column) {
  if (matrix && typeof matrix.at === "function") {
    return Number(matrix.at(row, column));
  }
  const data = matrix && matrix.data ? matrix.data : matrix;
  if (Array.isArray(data) && Array.isArray(data[0])) {
    return Number(data[row][column]);
  }
  // MediaPipe's packed 4×4 transform matrix uses column-major ordering.
  if (data && data.length >= 16) {
    return Number(data[column * 4 + row]);
  }
  return Number.NaN;
}

function poseFromMatrix(matrix) {
  if (!matrix) return null;
  const r00 = matrixCell(matrix, 0, 0);
  const r10 = matrixCell(matrix, 1, 0);
  const r21 = matrixCell(matrix, 2, 1);
  const r22 = matrixCell(matrix, 2, 2);
  const r20 = matrixCell(matrix, 2, 0);
  if (![r00, r10, r20, r21, r22].every(Number.isFinite)) return null;
  const degrees = 180 / Math.PI;
  return {
    yaw: Math.asin(Math.max(-1, Math.min(1, -r20))) * degrees,
    pitch: Math.atan2(r21, r22) * degrees,
    roll: Math.atan2(r10, r00) * degrees,
  };
}

function toPoint(landmarks, index) {
  const point = landmarks[index];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new Error("The face landmark detector returned incomplete geometry.");
  }
  return { x: point.x, y: point.y };
}

function mapLandmarks(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 478) {
    throw new Error("A complete 478-point face mesh was not returned.");
  }
  // MediaPipe Face Mesh indices. Left/right mean image-left/image-right here;
  // the same convention is applied to both files.
  return {
    faceLeft: toPoint(landmarks, 234),
    faceRight: toPoint(landmarks, 454),
    foreheadCenter: toPoint(landmarks, 10),
    chin: toPoint(landmarks, 152),
    leftEyeOuter: toPoint(landmarks, 33),
    leftEyeInner: toPoint(landmarks, 133),
    leftEyeTop: toPoint(landmarks, 159),
    leftEyeBottom: toPoint(landmarks, 145),
    leftPupil: toPoint(landmarks, 468),
    rightEyeInner: toPoint(landmarks, 362),
    rightEyeOuter: toPoint(landmarks, 263),
    rightEyeTop: toPoint(landmarks, 386),
    rightEyeBottom: toPoint(landmarks, 374),
    rightPupil: toPoint(landmarks, 473),
    noseRoot: toPoint(landmarks, 168),
    noseTip: toPoint(landmarks, 1),
    noseWingLeft: toPoint(landmarks, 98),
    noseWingRight: toPoint(landmarks, 327),
    mouthCornerLeft: toPoint(landmarks, 61),
    mouthCornerRight: toPoint(landmarks, 291),
    upperLipCenter: toPoint(landmarks, 13),
    lowerLipCenter: toPoint(landmarks, 14),
  };
}

function detectOneFace(bitmap, label) {
  const detectionResult = detector.detect(bitmap);
  const detections = detectionResult?.detections ?? [];
  if (detections.length !== 1) {
    throw new Error(
      `${label}: expected exactly one visible face, but the detector found ${detections.length}. Multiple or missing faces are not auto-matched.`,
    );
  }
  const detection = detections[0];
  const confidence = Number(detection.categories?.[0]?.score);
  if (!Number.isFinite(confidence)) {
    throw new Error(`${label}: face detector did not return a confidence score.`);
  }

  const landmarkResult = landmarker.detect(bitmap);
  const faces = landmarkResult?.faceLandmarks ?? [];
  if (faces.length !== 1) {
    throw new Error(`${label}: landmark model did not return exactly one face.`);
  }
  const pose = poseFromMatrix(landmarkResult.facialTransformationMatrixes?.[0]);
  if (!pose) {
    throw new Error(`${label}: could not derive head pose from the face transformation matrix.`);
  }

  return {
    confidence,
    pose,
    landmarks: mapLandmarks(faces[0]),
  };
}

function labelForMetric(metric) {
  return FEATURE_LABELS[metric] || metric.replaceAll("_", " ");
}

function renderResult(result) {
  resultNode.style.display = "block";
  decisionNode.className = "decision " + result.decision;
  decisionTag.textContent = result.decision;
  const copy = {
    pass: ["Within tolerance", "No measured facial geometry change crossed the configured review threshold."],
    review: ["Human review recommended", "At least one feature measure changed enough to warrant review."],
    block: ["Distortion threshold exceeded", "At least one feature measure changed beyond the configured blocking threshold. Reject this output or adjust the processing pipeline."],
    inconclusive: ["Comparison inconclusive", "The images could not be compared reliably. Check face count, detector confidence, head pose, and image quality."],
  };
  const [title, text] = copy[result.decision] || ["Result", result.reason];
  decisionTitle.textContent = title;
  decisionText.textContent = text;

  changesBody.replaceChildren();
  if (!result.changes || result.changes.length === 0) {
    changesPanel.classList.add("hidden");
    return;
  }
  changesPanel.classList.remove("hidden");
  const sorted = [...result.changes].sort(
    (a, b) => b.relativeChangePercent - a.relativeChangePercent,
  );
  for (const change of sorted) {
    const row = document.createElement("tr");
    const name = document.createElement("td");
    const value = document.createElement("td");
    const severity = document.createElement("td");
    name.textContent = labelForMetric(change.metric);
    value.textContent = change.relativeChangePercent.toFixed(1) + "%";
    severity.textContent = change.severity;
    severity.className = "severity-" + change.severity;
    row.append(name, value, severity);
    changesBody.append(row);
  }
}

async function analyze() {
  if (!fileState.reference || !fileState.candidate) return;
  analyzeButton.disabled = true;
  resultNode.style.display = "none";
  let referenceBitmap = null;
  let candidateBitmap = null;

  try {
    await initializeVision();
    setStatus("Decoding selected images locally…");
    [referenceBitmap, candidateBitmap] = await Promise.all([
      createImageBitmap(fileState.reference),
      createImageBitmap(fileState.candidate),
    ]);

    setStatus("Detecting one face in each image…");
    const reference = detectOneFace(referenceBitmap, "Original image");
    const candidate = detectOneFace(candidateBitmap, "Processed image");

    setStatus("Comparing facial geometry…");
    const result = analyzeFacePreservation(reference, candidate);
    renderResult(result);
    setStatus(
      `Analysis complete. Detector confidence: original ${(reference.confidence * 100).toFixed(0)}%, processed ${(candidate.confidence * 100).toFixed(0)}%.`,
    );
  } catch (error) {
    resultNode.style.display = "block";
    decisionNode.className = "decision inconclusive";
    decisionTag.textContent = "inconclusive";
    decisionTitle.textContent = "Unable to complete comparison";
    decisionText.textContent = error instanceof Error ? error.message : String(error);
    changesPanel.classList.add("hidden");
    setStatus("No pass/block result was produced.");
  } finally {
    referenceBitmap?.close?.();
    candidateBitmap?.close?.();
    analyzeButton.disabled = false;
  }
}

analyzeButton.addEventListener("click", analyze);

window.addEventListener("pagehide", () => {
  for (const url of objectUrls.values()) URL.revokeObjectURL(url);
  detector?.close?.();
  landmarker?.close?.();
});
