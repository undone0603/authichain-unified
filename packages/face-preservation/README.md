# @authichain/face-preservation

A small, dependency-free face-preservation guard for image pipelines. It detects meaningful changes in supplied facial geometry and rejects geometric transforms that can stretch or locally warp a face.

This is a **geometry integrity check**, not face recognition. It does not identify a person, infer identity, classify demographic or emotional traits, inspect image pixels, upload photos, or retain biometric templates. The host application supplies landmarks from its chosen detector and decides what to do with a result.

## What it does

- Compares normalized semantic landmarks across a source and processed image.
- Normalizes for translation, uniform scale and image roll before measuring feature proportions.
- Measures face aspect ratio, interocular spacing, eye width/opening, eye-level skew, nose size/placement, mouth width/opening/placement and chin placement.
- Returns `pass`, `review`, `block`, or `inconclusive`.
- Treats low detector confidence, materially different head pose, or inconsistent mirrored orientation as **inconclusive**, not proof of distortion.
- Rejects non-uniform scaling, shear, perspective warping, local face warping and mesh/liquify transforms.
- Allows crop only when detector-supplied bounds prove that the full face region remains in frame.
- Provides an optional prompt helper. Prompt instructions are not treated as a substitute for verification.

## Detector adapter contract

Map an external face detector's output to the following semantic landmarks. Coordinates are normalized to the whole image, with the origin at the top-left and both axes in `[0, 1]`. The left/right convention must remain consistent for both observations.

Required points are exported as `FACE_PRESERVATION_LANDMARK_KEYS`. The adapter must also provide:

- `confidence`: detector confidence in `[0, 1]`.
- `imageAspectRatio`: input width divided by input height. Required because detector x/y coordinates are independently normalized by image dimensions.
- `pose.yaw`, `pose.pitch`, `pose.roll`: head pose in degrees, using the same convention and detector for both images.

The geometry package has no detector dependency and remains model-agnostic. The browser tool ships a MediaPipe adapter at `public/face-preservation/mediapipe-adapter.js`; it maps the detector's 478-point output and pose matrix into this contract.

## Browser tool

A local upload-and-compare screen is available at `/face-preservation/index.html` when this repository is served. Choose an original image and a processed image, then run the analysis. It requires exactly one face in each image; it will not guess which face belongs to whom when multiple people appear. Use the same mirrored/unmirrored orientation for both images; inconsistent orientation is held as inconclusive.

The browser page loads MediaPipe Tasks Vision 1.5.0 WebAssembly and its published Face Detector / Face Landmarker models from jsDelivr and Google-hosted model assets. The images themselves are decoded and analyzed in the browser and are not uploaded to AuthiChain. The package core is shared with the browser page; no third-party image processing API is called.

The adapter maps MediaPipe's documented face-mesh landmarks (cheeks, forehead, chin, eye corners/iris, nose, and lips) and uses the facial transformation matrix for pose comparison. Keep detector and model versions pinned when recording or comparing results.

## Example

```js
import {
  analyzeFacePreservation,
  checkFaceSafeTransform,
  buildFacePreservationPrompt,
} from "@authichain/face-preservation";

const geometry = analyzeFacePreservation(sourceObservation, processedObservation);

if (geometry.decision === "block") {
  throw new Error("Reject output: facial geometry changed beyond tolerance.");
}
if (geometry.decision === "review" || geometry.decision === "inconclusive") {
  // Hold for an operator; do not silently accept or auto-correct the face.
}

const transform = checkFaceSafeTransform(
  { scaleX: 1.5, scaleY: 1.5, rotationDeg: 2 },
  { faceBounds: { left: 0.2, top: 0.1, right: 0.8, bottom: 0.9 } },
);
if (!transform.allowed) {
  throw new Error(`Unsafe transform: ${transform.issues.join(", ")}`);
}

const prompt = buildFacePreservationPrompt("A natural-light portrait in a garden");
// prompt.prompt and prompt.negativePrompt can be passed to a generation model.
```

## Decision rules

Default checks are intentionally conservative and configurable:

| Condition | Decision |
|---|---|
| Either detector confidence below 0.65 | `inconclusive` |
| Yaw or pitch changes by more than 7° | `inconclusive` |
| Any metric changes by at least 15% or 0.025 face-width units | `review` |
| Any metric changes by at least 30% or 0.06 face-width units | `block` |
| No metric crosses a threshold | `pass` |

In-plane roll is normalized by the landmark axes and reported, but does not by itself make the comparison inconclusive. The thresholds are initial engineering defaults, not clinically validated or universal perceptual limits. Calibrate them against a consented, representative, manually reviewed image set before production use. Expression, occlusion, lighting, camera angle and detector error can affect landmarks; never treat a geometry result as an identity claim.

## Integration requirements

For a production image pipeline:

1. Run the detector locally or in an explicitly authorized processing environment.
2. Keep source and candidate images in memory only unless the user explicitly requests storage.
3. Compare geometry only for sufficiently similar poses and detector confidence.
4. Run `checkFaceSafeTransform` before applying geometric transforms.
5. Run `analyzeFacePreservation` after generation or processing.
6. Block or hold uncertain output; do not auto-"repair" faces by inventing pixels or changing features.
7. Record the detector/model version, thresholds, input digests (where appropriate), output decision, and time if an evidence record is required. Do not store raw landmarks longer than needed.

## Limitations

The browser tool detects and compares faces, but it does **not** restore a distorted face or guarantee an image generator will obey a prompt. It is a local detector plus an auditable policy/measurement layer. A production generation pipeline still needs to call the transform gate before processing and the geometry check after generation; this PR does not change the existing QRON generation pipeline.
