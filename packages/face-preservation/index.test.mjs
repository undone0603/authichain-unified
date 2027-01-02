import assert from "node:assert/strict";
import test from "node:test";

import {
  createMediaPipeFaceObservation,
  getMediaPipeDetectionConfidence,
  mapMediaPipeLandmarks,
  poseFromMediaPipeMatrix,
} from "../../public/face-preservation/mediapipe-adapter.js";

import {
  analyzeFacePreservation,
  buildFacePreservationPrompt,
  checkFaceSafeTransform,
  FACE_PRESERVATION_LANDMARK_KEYS,
} from "./index.js";

function makeFace() {
  return {
    confidence: 0.98,
    imageAspectRatio: 1,
    pose: { yaw: 0, pitch: 0, roll: 0 },
    landmarks: {
      faceLeft: { x: 0.2, y: 0.2 },
      faceRight: { x: 0.8, y: 0.2 },
      foreheadCenter: { x: 0.5, y: 0.1 },
      chin: { x: 0.5, y: 0.9 },
      leftEyeOuter: { x: 0.32, y: 0.38 },
      leftEyeInner: { x: 0.42, y: 0.38 },
      leftEyeTop: { x: 0.37, y: 0.36 },
      leftEyeBottom: { x: 0.37, y: 0.4 },
      leftPupil: { x: 0.38, y: 0.38 },
      rightEyeInner: { x: 0.58, y: 0.38 },
      rightEyeOuter: { x: 0.68, y: 0.38 },
      rightEyeTop: { x: 0.63, y: 0.36 },
      rightEyeBottom: { x: 0.63, y: 0.4 },
      rightPupil: { x: 0.62, y: 0.38 },
      noseRoot: { x: 0.5, y: 0.4 },
      noseTip: { x: 0.5, y: 0.58 },
      noseWingLeft: { x: 0.46, y: 0.54 },
      noseWingRight: { x: 0.54, y: 0.54 },
      mouthCornerLeft: { x: 0.43, y: 0.66 },
      mouthCornerRight: { x: 0.57, y: 0.66 },
      upperLipCenter: { x: 0.5, y: 0.65 },
      lowerLipCenter: { x: 0.5, y: 0.67 },
    },
  };
}

function transformFace(face, { scale = 1, rotation = 0, tx = 0, ty = 0 } = {}) {
  const output = structuredClone(face);
  output.pose.roll += rotation;
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  for (const point of Object.values(output.landmarks)) {
    const x = (point.x - 0.5) * scale;
    const y = (point.y - 0.5) * scale;
    point.x = 0.5 + x * cos - y * sin + tx;
    point.y = 0.5 + x * sin + y * cos + ty;
  }
  return output;
}

test("exports a fixed semantic detector adapter contract", () => {
  assert.equal(FACE_PRESERVATION_LANDMARK_KEYS.length, 22);
  assert.ok(FACE_PRESERVATION_LANDMARK_KEYS.includes("noseTip"));
  assert.ok(FACE_PRESERVATION_LANDMARK_KEYS.includes("mouthCornerLeft"));
});

test("passes unchanged face geometry", () => {
  const face = makeFace();
  const result = analyzeFacePreservation(face, face);
  assert.equal(result.decision, "pass");
  assert.equal(result.changes.length, 0);
  assert.equal(result.metrics.reference.interocular_to_face_width, 0.4);
});

test("normalizes translation, uniform scale, and roll before comparison", () => {
  const reference = makeFace();
  const candidate = transformFace(reference, {
    scale: 0.82,
    rotation: 12,
    tx: 0.02,
    ty: -0.01,
  });
  const result = analyzeFacePreservation(reference, candidate);
  assert.equal(result.decision, "pass");
});

test("holds for a measurable but moderate feature change", () => {
  const reference = makeFace();
  const candidate = makeFace();
  candidate.landmarks.mouthCornerLeft.x = 0.444;
  candidate.landmarks.mouthCornerRight.x = 0.556;
  const result = analyzeFacePreservation(reference, candidate);
  assert.equal(result.decision, "review");
  assert.ok(result.changes.some((change) => change.metric === "mouth_width_to_face_width"));
});

test("blocks a severe feature geometry change", () => {
  const reference = makeFace();
  const candidate = makeFace();
  candidate.landmarks.mouthCornerLeft.x = 0.49;
  candidate.landmarks.mouthCornerRight.x = 0.51;
  const result = analyzeFacePreservation(reference, candidate);
  assert.equal(result.decision, "block");
});

test("returns inconclusive for low detector confidence", () => {
  const reference = makeFace();
  const candidate = makeFace();
  candidate.confidence = 0.3;
  const result = analyzeFacePreservation(reference, candidate);
  assert.equal(result.decision, "inconclusive");
  assert.equal(result.reason, "detector_confidence_below_threshold");
});

test("returns inconclusive when head pose is not comparable", () => {
  const reference = makeFace();
  const candidate = makeFace();
  candidate.pose.yaw = 18;
  const result = analyzeFacePreservation(reference, candidate);
  assert.equal(result.decision, "inconclusive");
  assert.equal(result.reason, "pose_changed_beyond_comparison_limit");
});

test("rejects invalid or incomplete detector observations", () => {
  const reference = makeFace();
  const candidate = makeFace();
  delete candidate.landmarks.noseTip;
  assert.throws(
    () => analyzeFacePreservation(reference, candidate),
    /candidate.landmarks.noseTip is required/,
  );

  const outOfRange = makeFace();
  outOfRange.landmarks.leftPupil.x = 1.2;
  assert.throws(
    () => analyzeFacePreservation(reference, outOfRange),
    /coordinates must be normalized/,
  );
});

test("allows uniform resizing, rotation, and translation", () => {
  const result = checkFaceSafeTransform({
    scaleX: 1.5,
    scaleY: 1.5,
    rotationDeg: 12,
    translateX: 0.1,
    translateY: -0.05,
  });
  assert.equal(result.allowed, true);
  assert.equal(result.decision, "allow");
});

test("rejects non-uniform scaling, shear, and perspective warp", () => {
  const stretch = checkFaceSafeTransform({ scaleX: 1.12, scaleY: 1 });
  assert.equal(stretch.allowed, false);
  assert.ok(stretch.issues.includes("non_uniform_scaling_would_distort_face"));

  const shear = checkFaceSafeTransform({ shearX: 0.02 });
  assert.ok(shear.issues.includes("shear_would_distort_face"));

  const perspective = checkFaceSafeTransform({ perspectiveStrength: 0.001 });
  assert.ok(perspective.issues.includes("perspective_warp_would_distort_face"));
});

test("rejects mesh and local face warps", () => {
  const result = checkFaceSafeTransform({ meshWarp: true, localFaceWarp: true });
  assert.equal(result.allowed, false);
  assert.ok(result.issues.includes("mesh_warp_not_allowed"));
  assert.ok(result.issues.includes("local_face_warp_not_allowed"));
});

test("allows crops only when supplied face bounds remain fully visible", () => {
  const crop = { left: 0.1, top: 0.05, right: 0.9, bottom: 0.95 };
  const faceBounds = { left: 0.2, top: 0.1, right: 0.8, bottom: 0.9 };
  assert.equal(
    checkFaceSafeTransform({ crop }, { faceBounds }).allowed,
    true,
  );

  const missingBounds = checkFaceSafeTransform({ crop });
  assert.equal(missingBounds.allowed, false);
  assert.ok(missingBounds.issues.includes("face_bounds_required_to_certify_crop"));

  const clipped = checkFaceSafeTransform(
    { crop: { left: 0.25, top: 0.1, right: 0.9, bottom: 0.9 } },
    { faceBounds },
  );
  assert.ok(clipped.issues.includes("crop_would_cut_off_face_region"));
});

test("prompt helper adds advisory preservation constraints", () => {
  const result = buildFacePreservationPrompt("A portrait in natural window light");
  assert.match(result.prompt, /preserve the subject's original facial proportions/i);
  assert.match(result.negativePrompt, /face morphing/i);
  assert.match(result.limitation, /advisory/i);
  assert.throws(() => buildFacePreservationPrompt("  "), /non-empty string/);
});

test("MediaPipe adapter maps semantic points from the documented mesh indices", () => {
  const points = Array.from({ length: 478 }, (_, index) => ({
    x: (index % 100) / 100,
    y: (index % 100) / 100,
    z: 0,
  }));
  const mapped = mapMediaPipeLandmarks(points);
  assert.equal(mapped.faceLeft.x, 0.34);
  assert.equal(mapped.faceRight.x, 0.54);
  assert.equal(mapped.noseTip.x, 0.01);
  assert.equal(mapped.mouthCornerLeft.x, 0.61);
  assert.equal(Object.keys(mapped).length, 22);
});

test("MediaPipe adapter derives pose from nested and column-major matrices", () => {
  const yaw = 15 * Math.PI / 180;
  const matrix = [
    [Math.cos(yaw), 0, Math.sin(yaw), 0],
    [0, 1, 0, 0],
    [-Math.sin(yaw), 0, Math.cos(yaw), 0],
    [0, 0, 0, 1],
  ];
  const nested = poseFromMediaPipeMatrix(matrix);
  assert.ok(Math.abs(nested.yaw - 15) < 1e-6);
  assert.ok(Math.abs(nested.pitch) < 1e-6);
  assert.ok(Math.abs(nested.roll) < 1e-6);

  const columnMajor = Array.from({ length: 4 }, (_, column) =>
    matrix.map((row) => row[column]),
  ).flat();
  const flat = poseFromMediaPipeMatrix({ data: columnMajor, rows: 4, columns: 4 });
  assert.ok(Math.abs(flat.yaw - 15) < 1e-6);

  const typed = poseFromMediaPipeMatrix(new Float32Array(columnMajor));
  assert.ok(Math.abs(typed.yaw - 15) < 1e-4);
});

test("MediaPipe adapter requires a detector score and a single face", () => {
  assert.equal(
    getMediaPipeDetectionConfidence({ categories: [{ score: 0.91 }] }),
    0.91,
  );
  assert.equal(getMediaPipeDetectionConfidence({ categories: [] }), null);

  const landmarks = Array.from({ length: 478 }, (_, index) => ({
    x: (index % 100) / 100,
    y: (index % 100) / 100,
    z: 0,
  }));
  const result = {
    faceLandmarks: [landmarks],
    facialTransformationMatrixes: [[[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]],
  };
  const observation = createMediaPipeFaceObservation(result, 0.91, 1);
  assert.equal(observation.confidence, 0.91);
  assert.equal(observation.pose.yaw, 0);
  assert.equal(observation.landmarks.noseTip.x, 0.01);
  assert.throws(
    () => createMediaPipeFaceObservation({ faceLandmarks: [landmarks, landmarks] }, 0.91, 1),
    /exactly one face/,
  );
});

test("uses each image aspect ratio when comparing portrait and landscape frames", () => {
  const reference = makeFace();
  const candidate = makeFace();
  reference.imageAspectRatio = 0.75;
  candidate.imageAspectRatio = 1.5;
  const result = analyzeFacePreservation(reference, candidate);
  assert.equal(result.decision, "pass");
  assert.ok(
    Math.abs(
      result.metrics.reference.face_height_to_width -
      result.metrics.candidate.face_height_to_width,
    ) < 1e-10,
  );
});

test("returns inconclusive when one image is horizontally mirrored", () => {
  const reference = makeFace();
  const candidate = makeFace();
  for (const point of Object.values(candidate.landmarks)) {
    point.x = 1 - point.x;
  }
  const result = analyzeFacePreservation(reference, candidate);
  assert.equal(result.decision, "inconclusive");
  assert.equal(result.reason, "image_orientation_or_mirroring_changed");
});
