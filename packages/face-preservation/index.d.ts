export type FacePoint = { x: number; y: number };

export interface FaceLandmarks {
  faceLeft: FacePoint;
  faceRight: FacePoint;
  foreheadCenter: FacePoint;
  chin: FacePoint;
  leftEyeOuter: FacePoint;
  leftEyeInner: FacePoint;
  leftEyeTop: FacePoint;
  leftEyeBottom: FacePoint;
  leftPupil: FacePoint;
  rightEyeInner: FacePoint;
  rightEyeOuter: FacePoint;
  rightEyeTop: FacePoint;
  rightEyeBottom: FacePoint;
  rightPupil: FacePoint;
  noseRoot: FacePoint;
  noseTip: FacePoint;
  noseWingLeft: FacePoint;
  noseWingRight: FacePoint;
  mouthCornerLeft: FacePoint;
  mouthCornerRight: FacePoint;
  upperLipCenter: FacePoint;
  lowerLipCenter: FacePoint;
}

export interface FaceObservation {
  /** Detector confidence, from 0 to 1. */
  confidence: number;
  /** Input image width divided by height; required for correct aspect-ratio normalization. */
  imageAspectRatio: number;
  /** Head pose in degrees, from the same detector for both observations. */
  pose: { yaw: number; pitch: number; roll: number };
  /** Semantic face landmarks mapped from any compatible detector. */
  landmarks: FaceLandmarks;
}

export type FacePreservationDecision = "pass" | "review" | "block" | "inconclusive";

export interface FaceChange {
  metric: string;
  reference: number;
  candidate: number;
  absoluteDelta: number;
  relativeChangePercent: number;
  severity: "review" | "block";
}

export interface AnalyzeFacePreservationOptions {
  minDetectionConfidence?: number;
  maxPoseDeltaDegrees?: { yaw?: number; pitch?: number; roll?: number };
  reviewAbsoluteDelta?: number;
  blockAbsoluteDelta?: number;
  reviewRelativeChangePercent?: number;
  blockRelativeChangePercent?: number;
  relativeChangeFloor?: number;
}

export interface FacePreservationResult {
  decision: FacePreservationDecision;
  reason: string;
  referenceConfidence: number;
  candidateConfidence: number;
  poseDelta: { yaw: number; pitch: number; roll: number } | null;
  changes: FaceChange[];
  metrics: {
    reference: Record<string, number>;
    candidate: Record<string, number>;
  } | null;
}

export interface FaceBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FaceSafeTransform {
  scaleX?: number;
  scaleY?: number;
  rotationDeg?: number;
  translateX?: number;
  translateY?: number;
  shearX?: number;
  shearY?: number;
  perspectiveStrength?: number;
  meshWarp?: boolean;
  localFaceWarp?: boolean;
  crop?: FaceBounds;
}

export interface FaceSafeTransformOptions {
  maxAnisotropy?: number;
  maxShear?: number;
  maxPerspective?: number;
  faceBounds?: FaceBounds;
}

export function analyzeFacePreservation(
  reference: FaceObservation,
  candidate: FaceObservation,
  options?: AnalyzeFacePreservationOptions,
): FacePreservationResult;

export function checkFaceSafeTransform(
  transform?: FaceSafeTransform,
  options?: FaceSafeTransformOptions,
): {
  allowed: boolean;
  decision: "allow" | "block";
  issues: string[];
  appliedPolicy: {
    maxAnisotropy: number;
    maxShear: number;
    maxPerspective: number;
    requiresFullFaceInsideCrop: true;
  };
};

export function buildFacePreservationPrompt(basePrompt: string): {
  prompt: string;
  negativePrompt: string;
  limitation: string;
};

export const FACE_PRESERVATION_DEFAULTS: Readonly<{
  minDetectionConfidence: number;
  maxPoseDeltaDegrees: Readonly<{ yaw: number; pitch: number; roll: number }>;
  reviewAbsoluteDelta: number;
  blockAbsoluteDelta: number;
  reviewRelativeChangePercent: number;
  blockRelativeChangePercent: number;
  relativeChangeFloor: number;
  maxAnisotropy: number;
  maxShear: number;
  maxPerspective: number;
}>;

export const FACE_PRESERVATION_LANDMARK_KEYS: readonly (keyof FaceLandmarks)[];
