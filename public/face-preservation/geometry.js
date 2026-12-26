const REQUIRED_POINTS = Object.freeze([
  "faceLeft",
  "faceRight",
  "foreheadCenter",
  "chin",
  "leftEyeOuter",
  "leftEyeInner",
  "leftEyeTop",
  "leftEyeBottom",
  "leftPupil",
  "rightEyeInner",
  "rightEyeOuter",
  "rightEyeTop",
  "rightEyeBottom",
  "rightPupil",
  "noseRoot",
  "noseTip",
  "noseWingLeft",
  "noseWingRight",
  "mouthCornerLeft",
  "mouthCornerRight",
  "upperLipCenter",
  "lowerLipCenter",
]);

const DEFAULTS = Object.freeze({
  minDetectionConfidence: 0.65,
  maxPoseDeltaDegrees: Object.freeze({ yaw: 7, pitch: 7, roll: 180 }),
  reviewAbsoluteDelta: 0.025,
  blockAbsoluteDelta: 0.06,
  reviewRelativeChangePercent: 15,
  blockRelativeChangePercent: 30,
  relativeChangeFloor: 0.08,
  maxAnisotropy: 0.015,
  maxShear: 0.003,
  maxPerspective: 0.00001,
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertFiniteNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
}

function assertNormalizedPoint(value, label) {
  if (!isRecord(value)) throw new TypeError(`${label} must be a point object`);
  assertFiniteNumber(value.x, `${label}.x`);
  assertFiniteNumber(value.y, `${label}.y`);
  if (value.x < 0 || value.x > 1 || value.y < 0 || value.y > 1) {
    throw new RangeError(`${label} coordinates must be normalized to [0, 1]`);
  }
}

function validateObservation(observation, label) {
  if (!isRecord(observation)) {
    throw new TypeError(`${label} must be an observation object`);
  }
  if (!isRecord(observation.landmarks)) {
    throw new TypeError(`${label}.landmarks is required`);
  }
  for (const key of REQUIRED_POINTS) {
    assertNormalizedPoint(observation.landmarks[key], `${label}.landmarks.${key}`);
  }
  assertFiniteNumber(observation.confidence, `${label}.confidence`);
  if (observation.confidence < 0 || observation.confidence > 1) {
    throw new RangeError(`${label}.confidence must be between 0 and 1`);
  }
  assertFiniteNumber(observation.imageAspectRatio, `${label}.imageAspectRatio`);
  if (observation.imageAspectRatio <= 0 || observation.imageAspectRatio > 10) {
    throw new RangeError(`${label}.imageAspectRatio must be greater than 0 and at most 10`);
  }
  if (!isRecord(observation.pose)) {
    throw new TypeError(`${label}.pose is required (yaw, pitch, roll in degrees)`);
  }
  for (const axis of ["yaw", "pitch", "roll"]) {
    assertFiniteNumber(observation.pose[axis], `${label}.pose.${axis}`);
  }
}

function subtract(a, b) {
  return { x: a.x - b.x, y: a.y - b.y };
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y;
}

function length(a) {
  return Math.hypot(a.x, a.y);
}

function normalize(a, label) {
  const magnitude = length(a);
  if (magnitude < 1e-8) throw new RangeError(`${label} has zero length`);
  return { x: a.x / magnitude, y: a.y / magnitude };
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function project(point, origin, xAxis, yAxis, scale) {
  const relative = subtract(point, origin);
  return {
    x: dot(relative, xAxis) / scale,
    y: dot(relative, yAxis) / scale,
  };
}

function distance2d(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function round(value) {
  return Math.round(value * 10000) / 10000;
}

function deriveMetrics(observation, label) {
  // MediaPipe normalizes x by image width and y by image height. Convert x
  // into height-relative units before measuring ratios, otherwise portrait
  // and landscape inputs produce aspect-ratio-dependent false positives.
  const aspectRatio = observation.imageAspectRatio;
  const p = Object.fromEntries(
    Object.entries(observation.landmarks).map(([key, point]) => [
      key,
      { x: point.x * aspectRatio, y: point.y },
    ]),
  );
  const horizontal = normalize(
    subtract(p.faceRight, p.faceLeft),
    `${label}.faceWidth`,
  );
  const rawVertical = subtract(p.chin, p.foreheadCenter);
  const verticalComponent = dot(rawVertical, horizontal);
  const vertical = normalize(
    {
      x: rawVertical.x - horizontal.x * verticalComponent,
      y: rawVertical.y - horizontal.y * verticalComponent,
    },
    `${label}.faceHeight`,
  );
  const faceWidth = dot(subtract(p.faceRight, p.faceLeft), horizontal);
  const faceHeight = dot(rawVertical, vertical);
  if (faceWidth < 0.02 || faceHeight < 0.02) {
    throw new RangeError(`${label} face bounds are too small or degenerate`);
  }

  const eyeMidpoint = midpoint(p.leftPupil, p.rightPupil);
  const q = Object.fromEntries(
    REQUIRED_POINTS.map((key) => [
      key,
      project(p[key], eyeMidpoint, horizontal, vertical, faceWidth),
    ]),
  );

  const leftEyeWidth = Math.abs(q.leftEyeOuter.x - q.leftEyeInner.x);
  const rightEyeWidth = Math.abs(q.rightEyeOuter.x - q.rightEyeInner.x);
  const mouthWidth = Math.abs(q.mouthCornerRight.x - q.mouthCornerLeft.x);
  if (leftEyeWidth < 1e-5 || rightEyeWidth < 1e-5 || mouthWidth < 1e-5) {
    throw new RangeError(`${label} eye or mouth geometry is degenerate`);
  }

  return {
    face_height_to_width: faceHeight / faceWidth,
    interocular_to_face_width: Math.abs(q.rightPupil.x - q.leftPupil.x),
    left_eye_width_to_face_width: leftEyeWidth,
    right_eye_width_to_face_width: rightEyeWidth,
    left_eye_opening_to_width: Math.abs(q.leftEyeTop.y - q.leftEyeBottom.y) / leftEyeWidth,
    right_eye_opening_to_width: Math.abs(q.rightEyeTop.y - q.rightEyeBottom.y) / rightEyeWidth,
    eye_level_skew_to_face_width: Math.abs(q.rightPupil.y - q.leftPupil.y),
    nose_width_to_face_width: Math.abs(q.noseWingRight.x - q.noseWingLeft.x),
    nose_length_to_face_width: Math.abs(q.noseTip.y - q.noseRoot.y),
    nose_tip_horizontal_offset: q.noseTip.x,
    nose_tip_vertical_position: q.noseTip.y,
    mouth_width_to_face_width: mouthWidth,
    mouth_opening_to_face_width: Math.abs(q.lowerLipCenter.y - q.upperLipCenter.y),
    mouth_center_horizontal_offset:
      (q.mouthCornerLeft.x + q.mouthCornerRight.x) / 2,
    mouth_center_vertical_position:
      (q.mouthCornerLeft.y + q.mouthCornerRight.y) / 2,
    chin_vertical_position: q.chin.y,
  };
}

function inconclusive(reason, reference, candidate, poseDelta = null) {
  return {
    decision: "inconclusive",
    reason,
    referenceConfidence: reference.confidence,
    candidateConfidence: candidate.confidence,
    poseDelta,
    changes: [],
    metrics: null,
  };
}

/**
 * Compare facial proportions supplied by an external landmark detector.
 *
 * Coordinates must be normalized image coordinates in [0, 1]. The caller
 * maps its detector's landmark indices to the documented semantic keys.
 * This function does not identify people, inspect pixels, or store images.
 */
export function analyzeFacePreservation(reference, candidate, options = {}) {
  validateObservation(reference, "reference");
  validateObservation(candidate, "candidate");

  const minConfidence =
    options.minDetectionConfidence ?? DEFAULTS.minDetectionConfidence;
  assertFiniteNumber(minConfidence, "minDetectionConfidence");
  if (minConfidence < 0 || minConfidence > 1) {
    throw new RangeError("minDetectionConfidence must be between 0 and 1");
  }

  if (
    reference.confidence < minConfidence ||
    candidate.confidence < minConfidence
  ) {
    return inconclusive("detector_confidence_below_threshold", reference, candidate);
  }

  const referenceOrientation = Math.sign(
    reference.landmarks.faceRight.x - reference.landmarks.faceLeft.x,
  );
  const candidateOrientation = Math.sign(
    candidate.landmarks.faceRight.x - candidate.landmarks.faceLeft.x,
  );
  if (
    referenceOrientation === 0 ||
    candidateOrientation === 0 ||
    referenceOrientation !== candidateOrientation
  ) {
    return inconclusive(
      "image_orientation_or_mirroring_changed",
      reference,
      candidate,
    );
  }

  const poseDelta = {
    yaw: round(Math.abs(reference.pose.yaw - candidate.pose.yaw)),
    pitch: round(Math.abs(reference.pose.pitch - candidate.pose.pitch)),
    roll: round(Math.abs(reference.pose.roll - candidate.pose.roll)),
  };
  const poseLimits = {
    ...DEFAULTS.maxPoseDeltaDegrees,
    ...(options.maxPoseDeltaDegrees || {}),
  };
  for (const axis of ["yaw", "pitch", "roll"]) {
    assertFiniteNumber(poseLimits[axis], `maxPoseDeltaDegrees.${axis}`);
    if (poseDelta[axis] > poseLimits[axis]) {
      return inconclusive("pose_changed_beyond_comparison_limit", reference, candidate, poseDelta);
    }
  }

  const referenceMetrics = deriveMetrics(reference, "reference");
  const candidateMetrics = deriveMetrics(candidate, "candidate");
  const reviewAbsoluteDelta =
    options.reviewAbsoluteDelta ?? DEFAULTS.reviewAbsoluteDelta;
  const blockAbsoluteDelta =
    options.blockAbsoluteDelta ?? DEFAULTS.blockAbsoluteDelta;
  const reviewRelativeChangePercent =
    options.reviewRelativeChangePercent ?? DEFAULTS.reviewRelativeChangePercent;
  const blockRelativeChangePercent =
    options.blockRelativeChangePercent ?? DEFAULTS.blockRelativeChangePercent;
  const relativeChangeFloor =
    options.relativeChangeFloor ?? DEFAULTS.relativeChangeFloor;

  for (const [name, value] of Object.entries({
    reviewAbsoluteDelta,
    blockAbsoluteDelta,
    reviewRelativeChangePercent,
    blockRelativeChangePercent,
    relativeChangeFloor,
  })) {
    assertFiniteNumber(value, name);
    if (value < 0) throw new RangeError(`${name} cannot be negative`);
  }
  if (blockAbsoluteDelta < reviewAbsoluteDelta) {
    throw new RangeError("blockAbsoluteDelta must be >= reviewAbsoluteDelta");
  }
  if (blockRelativeChangePercent < reviewRelativeChangePercent) {
    throw new RangeError(
      "blockRelativeChangePercent must be >= reviewRelativeChangePercent",
    );
  }

  const changes = Object.keys(referenceMetrics).map((name) => {
    const before = referenceMetrics[name];
    const after = candidateMetrics[name];
    const absoluteDelta = Math.abs(after - before);
    const relativeChangePercent =
      (absoluteDelta / Math.max(Math.abs(before), relativeChangeFloor)) * 100;
    let severity = "none";
    if (
      absoluteDelta >= blockAbsoluteDelta ||
      relativeChangePercent >= blockRelativeChangePercent
    ) {
      severity = "block";
    } else if (
      absoluteDelta >= reviewAbsoluteDelta ||
      relativeChangePercent >= reviewRelativeChangePercent
    ) {
      severity = "review";
    }
    return {
      metric: name,
      reference: round(before),
      candidate: round(after),
      absoluteDelta: round(absoluteDelta),
      relativeChangePercent: round(relativeChangePercent),
      severity,
    };
  });

  const decision = changes.some((item) => item.severity === "block")
    ? "block"
    : changes.some((item) => item.severity === "review")
      ? "review"
      : "pass";

  return {
    decision,
    reason:
      decision === "pass"
        ? "facial_geometry_within_configured_tolerance"
        : decision === "review"
          ? "facial_geometry_change_requires_human_review"
          : "facial_geometry_change_exceeds_configured_tolerance",
    referenceConfidence: reference.confidence,
    candidateConfidence: candidate.confidence,
    poseDelta,
    changes: changes.filter((item) => item.severity !== "none"),
    metrics: {
      reference: Object.fromEntries(
        Object.entries(referenceMetrics).map(([key, value]) => [key, round(value)]),
      ),
      candidate: Object.fromEntries(
        Object.entries(candidateMetrics).map(([key, value]) => [key, round(value)]),
      ),
    },
  };
}

function validateBounds(bounds, label) {
  if (!isRecord(bounds)) throw new TypeError(`${label} must be an object`);
  for (const key of ["left", "top", "right", "bottom"]) {
    assertFiniteNumber(bounds[key], `${label}.${key}`);
    if (bounds[key] < 0 || bounds[key] > 1) {
      throw new RangeError(`${label} values must be between 0 and 1`);
    }
  }
  if (bounds.left >= bounds.right || bounds.top >= bounds.bottom) {
    throw new RangeError(`${label} must have positive width and height`);
  }
}

/**
 * Fail-closed policy for geometric image operations.
 *
 * Uniform resize, rotation and translations preserve facial proportions.
 * Anisotropic scale, shear, perspective and local/mesh warps are rejected.
 * Crops are accepted only when detector-supplied face bounds prove that the
 * whole face remains inside the crop.
 */
export function checkFaceSafeTransform(transform = {}, options = {}) {
  if (!isRecord(transform)) throw new TypeError("transform must be an object");
  const issues = [];

  const read = (key, fallback) => {
    const value = transform[key] ?? fallback;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      issues.push(`${key}_must_be_finite`);
      return fallback;
    }
    return value;
  };

  const scaleX = read("scaleX", 1);
  const scaleY = read("scaleY", 1);
  const shearX = read("shearX", 0);
  const shearY = read("shearY", 0);
  const perspective = Math.abs(read("perspectiveStrength", 0));
  read("rotationDeg", 0);
  read("translateX", 0);
  read("translateY", 0);

  const maxAnisotropy = options.maxAnisotropy ?? DEFAULTS.maxAnisotropy;
  const maxShear = options.maxShear ?? DEFAULTS.maxShear;
  const maxPerspective = options.maxPerspective ?? DEFAULTS.maxPerspective;
  for (const [name, value] of Object.entries({
    maxAnisotropy,
    maxShear,
    maxPerspective,
  })) {
    assertFiniteNumber(value, name);
    if (value < 0) throw new RangeError(`${name} cannot be negative`);
  }

  if (scaleX <= 0 || scaleY <= 0) issues.push("scale_must_be_positive");
  if (scaleX > 0 && scaleY > 0) {
    const anisotropy = Math.abs(scaleX - scaleY) / Math.max(scaleX, scaleY);
    if (anisotropy > maxAnisotropy) {
      issues.push("non_uniform_scaling_would_distort_face");
    }
  }
  if (Math.abs(shearX) > maxShear || Math.abs(shearY) > maxShear) {
    issues.push("shear_would_distort_face");
  }
  if (perspective > maxPerspective) {
    issues.push("perspective_warp_would_distort_face");
  }
  if (transform.meshWarp === true) issues.push("mesh_warp_not_allowed");
  if (transform.localFaceWarp === true) issues.push("local_face_warp_not_allowed");

  if (transform.crop !== undefined) {
    validateBounds(transform.crop, "crop");
    if (!options.faceBounds) {
      issues.push("face_bounds_required_to_certify_crop");
    } else {
      validateBounds(options.faceBounds, "faceBounds");
      const crop = transform.crop;
      const face = options.faceBounds;
      if (
        crop.left > face.left ||
        crop.top > face.top ||
        crop.right < face.right ||
        crop.bottom < face.bottom
      ) {
        issues.push("crop_would_cut_off_face_region");
      }
    }
  }

  const blockingIssues = issues.length > 0;
  return {
    allowed: !blockingIssues,
    decision: blockingIssues ? "block" : "allow",
    issues,
    appliedPolicy: {
      maxAnisotropy,
      maxShear,
      maxPerspective,
      requiresFullFaceInsideCrop: true,
    },
  };
}

/**
 * Optional prompt helper. Prompt wording is advisory; always run the
 * transform gate and post-generation geometry check for a real guarantee.
 */
export function buildFacePreservationPrompt(basePrompt) {
  if (typeof basePrompt !== "string" || !basePrompt.trim()) {
    throw new TypeError("basePrompt must be a non-empty string");
  }
  return {
    prompt: [
      basePrompt.trim(),
      "Preserve the subject's original facial proportions and feature placement.",
      "Keep eye spacing, eye shape, nose width and length, mouth width, jawline, and face shape consistent.",
      "Do not beautify, idealize, symmetrize, age, de-age, or reshape facial features.",
      "Avoid facial retouching, liquify effects, face morphing, and perspective warping.",
    ].join(" "),
    negativePrompt: [
      "distorted face",
      "warped facial features",
      "asymmetric eyes",
      "uneven pupils",
      "deformed nose",
      "altered mouth",
      "stretched jaw",
      "face morphing",
      "beautification",
      "liquify",
      "plastic skin",
    ].join(", "),
    limitation:
      "Prompt constraints are advisory and do not replace geometry verification.",
  };
}

export const FACE_PRESERVATION_DEFAULTS = DEFAULTS;
export const FACE_PRESERVATION_LANDMARK_KEYS = REQUIRED_POINTS;
