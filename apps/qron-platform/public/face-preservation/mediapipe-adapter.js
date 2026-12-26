/**
 * Adapter for MediaPipe Tasks Vision Face Landmarker output.
 *
 * Left/right use the fixed MediaPipe mesh-index convention. Keep the same
 * mirrored/unmirrored orientation for both images; the comparison core holds
 * mismatched landmark orientation as inconclusive.
 */
function toPoint(landmarks, index) {
  const point = landmarks[index];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new Error(`Face landmark ${index} is missing or invalid.`);
  }
  return { x: point.x, y: point.y };
}

export function mapMediaPipeLandmarks(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 478) {
    throw new Error("A complete 478-point face mesh was not returned.");
  }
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

function matrixCell(matrix, row, column) {
  if (
    matrix &&
    typeof matrix.at === "function" &&
    !ArrayBuffer.isView(matrix)
  ) {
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

export function poseFromMediaPipeMatrix(matrix) {
  if (!matrix) return null;
  const r00 = matrixCell(matrix, 0, 0);
  const r10 = matrixCell(matrix, 1, 0);
  const r20 = matrixCell(matrix, 2, 0);
  const r21 = matrixCell(matrix, 2, 1);
  const r22 = matrixCell(matrix, 2, 2);
  if (![r00, r10, r20, r21, r22].every(Number.isFinite)) return null;

  const degrees = 180 / Math.PI;
  return {
    yaw: Math.asin(Math.max(-1, Math.min(1, -r20))) * degrees,
    pitch: Math.atan2(r21, r22) * degrees,
    roll: Math.atan2(r10, r00) * degrees,
  };
}

export function getMediaPipeDetectionConfidence(detection) {
  const score = Number(detection?.categories?.[0]?.score);
  return Number.isFinite(score) && score >= 0 && score <= 1 ? score : null;
}

export function createMediaPipeFaceObservation(
  landmarkerResult,
  confidence,
  imageAspectRatio,
) {
  const faces = landmarkerResult?.faceLandmarks ?? [];
  if (faces.length !== 1) {
    throw new Error("Landmarker must return exactly one face.");
  }
  const pose = poseFromMediaPipeMatrix(
    landmarkerResult?.facialTransformationMatrixes?.[0],
  );
  if (!pose) {
    throw new Error("Could not derive head pose from the face transformation matrix.");
  }
  if (typeof confidence !== "number" || !Number.isFinite(confidence)) {
    throw new Error("A valid face detector confidence score is required.");
  }
  if (
    typeof imageAspectRatio !== "number" ||
    !Number.isFinite(imageAspectRatio) ||
    imageAspectRatio <= 0 ||
    imageAspectRatio > 10
  ) {
    throw new Error("A valid image aspect ratio (width / height) is required.");
  }
  return {
    confidence,
    imageAspectRatio,
    pose,
    landmarks: mapMediaPipeLandmarks(faces[0]),
  };
}
