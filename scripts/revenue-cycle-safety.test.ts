import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isCloserExecutionEnabled } from "./revenue-cycle";

const workflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/revenue-cycle.yml"),
  "utf8",
);

describe("revenue-cycle live side-effect switches", () => {
  it("closer proposal execution requires both live mode and explicit opt-in", () => {
    expect(isCloserExecutionEnabled(true, "true")).toBe(false);
    expect(isCloserExecutionEnabled(false, undefined)).toBe(false);
    expect(isCloserExecutionEnabled(false, "false")).toBe(false);
    expect(isCloserExecutionEnabled(false, "true")).toBe(true);
  });

  it("workflow defaults dunning to off unless its explicit variable is true", () => {
    expect(workflow).toContain(
      'if [ "$DRY_RUN" = "false" ] && [ "${{ vars.DUNNING_ENABLED }}" = "true" ]; then',
    );
    expect(workflow).not.toContain(
      '[ "${{ vars.DUNNING_ENABLED }}" != "false" ]',
    );
  });

  it("workflow defaults proposal execution to off unless its explicit variable is true", () => {
    expect(workflow).toContain(
      'if [ "$DRY_RUN" = "false" ] && [ "${{ vars.CLOSER_EXECUTE }}" = "true" ]; then',
    );
    expect(workflow).not.toContain(
      '[ "${{ vars.CLOSER_EXECUTE }}" != "false" ]',
    );
  });
});
