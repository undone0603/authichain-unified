import type { ObservationSourceType, VerificationObservation } from "./types";

/** Surface adapters normalize native evidence; they do not grant authority. */
export interface VerificationObservationAdapter<Input> {
  readonly id: string;
  readonly version: string;
  readonly sourceType: ObservationSourceType;
  normalize(input: Input): readonly VerificationObservation[];
}

export function applyObservationAdapter<Input>(
  adapter: VerificationObservationAdapter<Input>,
  input: Input
): VerificationObservation[] {
  return adapter.normalize(input).map(observation => ({
    ...observation,
    provenance: {
      adapterId: adapter.id,
      adapterVersion: adapter.version,
      sourceType: adapter.sourceType,
    },
  }));
}

/** Fixture-only adapter used by M1 tests; it performs no I/O. */
export function createFixtureObservationAdapter(
  observations: readonly VerificationObservation[]
): VerificationObservationAdapter<void> {
  return {
    id: "fixture-observation-adapter",
    version: "1.0.0",
    sourceType: "fixture",
    normalize: () => observations,
  };
}
