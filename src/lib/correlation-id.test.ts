import { describe, expect, it } from "vitest";
import {
  CORRELATION_HEADER,
  readCorrelationId,
  withCorrelationId,
} from "./correlation-id";

describe("AuthiChain correlation IDs", () => {
  it("propagates a correlation ID through request headers", () => {
    const headers = withCorrelationId(
      { accept: "application/json" },
      "trace-123",
    );
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get(CORRELATION_HEADER)).toBe("trace-123");
    expect(readCorrelationId(headers)).toBe("trace-123");
  });

  it("ignores a missing or blank correlation ID", () => {
    expect(readCorrelationId(new Headers())).toBeNull();
    expect(readCorrelationId(new Headers({ [CORRELATION_HEADER]: "  " }))).toBeNull();
  });
});
