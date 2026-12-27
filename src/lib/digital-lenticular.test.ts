// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  DIGITAL_LENTICULAR_DECISION_CONTRACT,
  canonicalDigitalLenticularResolveUrl,
  classifyDigitalLenticularResponse,
  digitalLenticularStatusMessage,
  resolveDigitalLenticularQr,
  validateDigitalLenticularInput,
} from "./digital-lenticular";
const OBJECT_ID = "qron:url:1a2b3c4d";
const RESOLVE_URL = canonicalDigitalLenticularResolveUrl(OBJECT_ID);
const VERIFIED = {
  valid: true,
  decision: "verified",
  decision_contract: DIGITAL_LENTICULAR_DECISION_CONTRACT,
};

describe("digital lenticular QR contract", () => {
  it("builds the canonical apex Living QR URL from an existing object id", () => {
    expect(RESOLVE_URL).toBe(
      "https://authichain.com/qron/r/qron%3Aurl%3A1a2b3c4d"
    );
  });
  it("rejects malformed object identifiers", () => {
    expect(validateDigitalLenticularInput("demo", RESOLVE_URL)).toEqual({
      ok: false,
      error: "object_id_invalid",
    });
  });

  it("requires the canonical lowercase QRON object ID", () => {
    expect(
      validateDigitalLenticularInput("qron:url:1A2B3C4D", RESOLVE_URL).ok
    ).toBe(false);
  });
  it("rejects sister hosts, altered paths, query strings and fragments", () => {
    for (const url of [
      RESOLVE_URL.replace("authichain.com", "qron.space"),
      RESOLVE_URL + "/other",
      RESOLVE_URL + "?token=secret",
      RESOLVE_URL + "#fragment",
    ]) {
      expect(validateDigitalLenticularInput(OBJECT_ID, url).ok).toBe(false);
    }
  });
  it("requires the exact QRON id in the canonical path", () => {
    expect(validateDigitalLenticularInput(OBJECT_ID, RESOLVE_URL).ok).toBe(
      true
    );
    expect(
      validateDigitalLenticularInput(
        OBJECT_ID,
        canonicalDigitalLenticularResolveUrl("qron:url:87654321")
      ).ok
    ).toBe(false);
  });
  it("accepts only HTTP 200 plus the exact positive decision contract", () => {
    expect(classifyDigitalLenticularResponse(200, VERIFIED).state).toBe(
      "verified"
    );
    expect(
      classifyDigitalLenticularResponse(200, { ...VERIFIED, valid: false })
        .state
    ).toBe("not_verified");
    expect(
      classifyDigitalLenticularResponse(200, {
        ...VERIFIED,
        decision_contract: "different",
      }).state
    ).toBe("contract_mismatch");
    expect(classifyDigitalLenticularResponse(201, VERIFIED).state).toBe(
      "unavailable"
    );
  });
  it("maps missing, adverse and infrastructure results without claiming counterfeit", () => {
    expect(
      classifyDigitalLenticularResponse(404, {
        error: "presentation_not_found",
      }).state
    ).toBe("not_found");
    expect(
      classifyDigitalLenticularResponse(409, { decision: "revoked" }).state
    ).toBe("not_verified");
    expect(
      classifyDigitalLenticularResponse(400, { decision: "indeterminate" })
        .state
    ).toBe("invalid_or_indeterminate");
    expect(classifyDigitalLenticularResponse(503, {}).state).toBe(
      "unavailable"
    );
    expect(classifyDigitalLenticularResponse(200, null).state).toBe(
      "unavailable"
    );
  });
  it("uses the apex resolver with no-store, no credentials and no payment data", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.method).toBe("GET");
      expect(init.cache).toBe("no-store");
      expect(init.credentials).toBe("omit");
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({ Accept: "application/json" });
      return new Response(JSON.stringify(VERIFIED), { status: 200 });
    });
    const result = await resolveDigitalLenticularQr(
      OBJECT_ID,
      RESOLVE_URL,
      fetchMock as unknown as typeof fetch
    );
    expect(result.state).toBe("verified");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("does not call the network for an invalid resolver URL", async () => {
    const fetchMock = vi.fn();
    const result = await resolveDigitalLenticularQr(
      OBJECT_ID,
      RESOLVE_URL.replace("authichain.com", "qron.space"),
      fetchMock as unknown as typeof fetch
    );
    expect(result.state).toBe("contract_mismatch");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("uses precise non-counterfeit status copy", () => {
    expect(
      digitalLenticularStatusMessage({ state: "not_found", httpStatus: 404 })
    ).toContain("not evidence");
  });
});
