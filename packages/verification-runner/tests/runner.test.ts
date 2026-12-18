import { webcrypto as nodeWebCrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  applyObservationAdapter,
  AUTHICHAIN_PUBLIC_MCP_X402_PROFILE,
  canonicalizeVerificationReport,
  createFixtureObservationAdapter,
  digestVerificationReport,
  evaluateVerificationRun,
  PUBLIC_MCP_PROFILE,
  MCP_LEGACY_INITIALIZE_PROFILE,
  type VerificationObservation,
} from "../src/index";
import type { VerificationRunInput } from "../src/engine";

const capturedAt = "2026-12-14T16:00:00.000Z";
const provenance = {
  adapterId: "test-adapter",
  adapterVersion: "1.0.0",
  sourceType: "fixture" as const,
};

function validObservations(): VerificationObservation[] {
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": {
      name: "M1 fixture",
      version: "1.0.0",
    },
  };
  const paymentRequired = btoa(
    JSON.stringify({
      x402Version: 2,
      resource: {
        url: "https://example.org/mcp",
        description: "Fixture service",
        mimeType: "application/json",
      },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "5000",
          asset: "0x0000000000000000000000000000000000000001",
          payTo: "0x0000000000000000000000000000000000000002",
          maxTimeoutSeconds: 60,
        },
      ],
    })
  );
  return [
    {
      id: "http-1",
      kind: "http_response",
      availability: "observed",
      capturedAt,
      provenance,
      statusCode: 200,
      contentType: "application/json",
    },
    {
      id: "discover-1",
      kind: "mcp_discover",
      availability: "observed",
      capturedAt,
      provenance,
      requestId: 1,
      request: {
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: { _meta: meta },
      },
      response: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          resultType: "complete",
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} },
          cacheScope: "public",
          ttlMs: 300000,
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "AuthiChain",
              version: "1.0.0",
            },
          },
        },
      },
    },
    {
      id: "tools-1",
      kind: "mcp_tools_list",
      availability: "observed",
      capturedAt,
      provenance,
      requestId: 2,
      request: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: { _meta: meta },
      },
      response: {
        jsonrpc: "2.0",
        id: 2,
        result: {
          resultType: "complete",
          tools: [
            {
              name: "verify_record",
              description: "Read-only lookup",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
      },
    },
    {
      id: "x402-1",
      kind: "x402_challenge",
      availability: "observed",
      capturedAt,
      provenance,
      statusCode: 402,
      headers: { "PAYMENT-REQUIRED": paymentRequired },
    },
  ];
}

function runInput(observations = validObservations()): VerificationRunInput {
  return {
    runId: "fixture-run-001",
    surface: "public_mcp",
    target: { id: "authichain-mcp", url: "https://example.org/mcp" },
    profileId: AUTHICHAIN_PUBLIC_MCP_X402_PROFILE.id,
    profileVersion: AUTHICHAIN_PUBLIC_MCP_X402_PROFILE.version,
    runnerVersion: "0.1.0",
    sourceRevision: "fixture-revision-abc123",
    startedAt: "2026-12-14T15:59:00.000Z",
    completedAt: capturedAt,
    observations,
  };
}

describe("shared verification runner M1", () => {
  it("passes the MCP+x402 fixture profile without implying authority or acceptance", () => {
    const report = evaluateVerificationRun(
      runInput(),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    expect(report.summary).toEqual({
      state: "passed",
      passed: 4,
      failed: 0,
      notTested: 0,
      errors: 0,
    });
    expect(report.assuranceBoundary).toEqual({
      authorization: "not_assessed",
      execution: "observations_only",
      authenticity: "not_assessed",
      independentCustody: "not_established",
      customerAcceptance: "not_assessed",
    });
    expect(report.run.sourceRevision).toBe("fixture-revision-abc123");
  });

  it("keeps x402 explicitly not tested when its observation is absent", () => {
    const observations = validObservations().filter(
      item => item.kind !== "x402_challenge"
    );
    const report = evaluateVerificationRun(
      runInput(observations),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    expect(report.summary.state).toBe("incomplete");
    expect(
      report.checks.find(check => check.id === "x402-v2-http-payment-required")
        ?.state
    ).toBe("not_tested");
  });

  it("preserves adapter errors instead of laundering them into passes", () => {
    const observations = validObservations().filter(
      item => item.kind !== "x402_challenge"
    );
    observations.push({
      id: "x402-error",
      kind: "x402_challenge",
      availability: "error",
      capturedAt,
      provenance,
      reasonCode: "fixture_transport_timeout",
    });
    const report = evaluateVerificationRun(
      runInput(observations),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    expect(report.summary.state).toBe("incomplete");
    expect(
      report.checks.find(check => check.id === "x402-v2-http-payment-required")
        ?.state
    ).toBe("error");
  });

  it("does not let a missing observation mask a different adapter error", () => {
    const profile = {
      id: "mixed-evidence-profile",
      version: "1.0.0",
      checks: [
        {
          id: "http-and-x402-required",
          requiredObservations: ["http_response", "x402_challenge"] as const,
          evaluate: () => ({
            state: "passed" as const,
            reasonCodes: [],
            observationIds: [],
            facts: {},
          }),
        },
      ],
    };
    const input = runInput([
      {
        id: "x402-error",
        kind: "x402_challenge",
        availability: "error",
        capturedAt,
        provenance,
        reasonCode: "fixture_transport_timeout",
      },
    ]);
    input.profileId = profile.id;
    input.profileVersion = profile.version;
    const result = evaluateVerificationRun(input, profile).checks[0];
    expect(result.state).toBe("error");
    expect(result.reasonCodes).toContain("observation_missing:http_response");
    expect(result.reasonCodes).toContain("observation_error:x402_challenge");
  });

  it("fails ambiguous duplicate observations rather than selecting a favorable one", () => {
    const observations = validObservations();
    const first = observations[0];
    if (first.kind !== "http_response") throw new Error("fixture_error");
    observations.push({ ...first, id: "http-duplicate", statusCode: 500 });
    const report = evaluateVerificationRun(
      runInput(observations),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    expect(report.summary.state).toBe("failed");
    expect(report.checks[0].reasonCodes).toContain(
      "ambiguous_observations:http_response"
    );
  });

  it("accepts valid discovery without optional caching metadata", () => {
    const observations = validObservations();
    const discovery = observations.find(item => item.kind === "mcp_discover");
    if (!discovery || !("response" in discovery))
      throw new Error("fixture_error");
    const response = discovery.response as { result: Record<string, unknown> };
    delete response.result.cacheScope;
    delete response.result.ttlMs;
    const report = evaluateVerificationRun(
      runInput(observations),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    expect(
      report.checks.find(check => check.id === "mcp-stateless-server-discover")
        ?.state
    ).toBe("passed");
  });

  it("rejects fractional JSON-RPC request and response IDs", () => {
    const observations = validObservations();
    const discovery = observations.find(item => item.kind === "mcp_discover");
    if (!discovery || !("request" in discovery) || !("response" in discovery))
      throw new Error("fixture_error");
    discovery.request = {
      jsonrpc: "2.0",
      id: 1.5,
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    };
    discovery.response = {
      jsonrpc: "2.0",
      id: 1.5,
      result: {
        resultType: "complete",
        supportedVersions: ["2026-07-28"],
        capabilities: {},
      },
    };
    const report = evaluateVerificationRun(
      runInput(observations),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    const reasons =
      report.checks.find(check => check.id === "mcp-stateless-server-discover")
        ?.reasonCodes ?? [];
    expect(reasons).toContain("mcp_request_id_missing_or_invalid");
    expect(reasons).toContain("jsonrpc_response_id_missing_or_invalid");
  });

  it("rejects malformed stateless MCP discovery and duplicate tool schemas", () => {
    const badDiscover = validObservations();
    const discovery = badDiscover.find(item => item.kind === "mcp_discover");
    if (!discovery || !("response" in discovery) || !("request" in discovery))
      throw new Error("fixture_error");
    discovery.request = {
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover",
      params: { _meta: { "io.modelcontextprotocol/clientCapabilities": {} } },
    };
    discovery.response = { jsonrpc: "1.0", result: {} };
    const report = evaluateVerificationRun(
      runInput(badDiscover),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    const reasons =
      report.checks.find(check => check.id === "mcp-stateless-server-discover")
        ?.reasonCodes ?? [];
    expect(reasons).toContain("mcp_request_protocol_version_missing_or_wrong");
    expect(reasons).toContain("jsonrpc_response_id_missing_or_invalid");

    const badTools = validObservations();
    const tools = badTools.find(item => item.kind === "mcp_tools_list");
    if (!tools || !("response" in tools)) throw new Error("fixture_error");
    tools.response = {
      jsonrpc: "2.0",
      id: 2,
      result: {
        resultType: "complete",
        tools: [
          { name: "duplicate", inputSchema: { type: "object" } },
          { name: "duplicate", inputSchema: { type: "string" } },
        ],
      },
    };
    const toolsReport = evaluateVerificationRun(
      runInput(badTools),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    expect(
      toolsReport.checks.find(check => check.id === "mcp-stateless-tools-list")
        ?.reasonCodes
    ).toContain("mcp_tool_name_duplicate");
  });

  it("rejects non-HTTPS or credential/query-bearing target locators", () => {
    const input = runInput();
    input.target.url = "http://example.org/mcp?token=secret";
    expect(() =>
      evaluateVerificationRun(input, AUTHICHAIN_PUBLIC_MCP_X402_PROFILE)
    ).toThrow("target_url_outside_m1_public_https_contract");
  });

  it("stamps fixture provenance and generates a stable SHA-256 report digest", async () => {
    const observations = applyObservationAdapter(
      createFixtureObservationAdapter(validObservations()),
      undefined
    );
    expect(
      observations.every(
        item => item.provenance.adapterId === "fixture-observation-adapter"
      )
    ).toBe(true);
    const report = evaluateVerificationRun(
      runInput(observations),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    const digest = await digestVerificationReport(report, nodeWebCrypto.subtle);
    expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    const reordered = {
      ...report,
      run: {
        ...report.run,
        target: { url: report.run.target.url, id: report.run.target.id },
      },
    };
    expect(
      await digestVerificationReport(reordered, nodeWebCrypto.subtle)
    ).toBe(digest);
    expect(canonicalizeVerificationReport(report)).not.toContain(
      "Read-only lookup"
    );
  });

  it("supports legacy initialize MCP under a separate versioned profile", () => {
    const observations: VerificationObservation[] = [
      {
        id: "legacy-http",
        kind: "http_response",
        availability: "observed",
        capturedAt,
        provenance,
        statusCode: 200,
      },
      {
        id: "legacy-init",
        kind: "mcp_initialize",
        availability: "observed",
        capturedAt,
        provenance,
        requestId: 1,
        response: {
          jsonrpc: "2.0",
          id: 1,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "Legacy MCP", version: "0.9" },
          },
        },
      },
      {
        id: "legacy-tools",
        kind: "mcp_tools_list",
        availability: "observed",
        capturedAt,
        provenance,
        requestId: 2,
        response: { jsonrpc: "2.0", id: 2, result: { tools: [] } },
      },
    ];
    const input = runInput(observations);
    input.profileId = MCP_LEGACY_INITIALIZE_PROFILE.id;
    input.profileVersion = MCP_LEGACY_INITIALIZE_PROFILE.version;
    expect(
      evaluateVerificationRun(input, MCP_LEGACY_INITIALIZE_PROFILE).summary
        .state
    ).toBe("passed");
  });

  it("does not accept a body-only 402 as x402 v2 HTTP conformance", () => {
    const observations = validObservations().map(item =>
      item.kind === "x402_challenge"
        ? {
            ...item,
            headers: {},
            body: {
              x402Version: 2,
              accepts: [{ network: "base", amount: "5000" }],
            },
          }
        : item
    );
    const report = evaluateVerificationRun(
      runInput(observations),
      AUTHICHAIN_PUBLIC_MCP_X402_PROFILE
    );
    expect(
      report.checks.find(check => check.id === "x402-v2-http-payment-required")
        ?.reasonCodes
    ).toContain("x402_payment_required_header_missing");
  });

  it("keeps the base public MCP profile independent of x402 evidence", () => {
    const input = runInput(
      validObservations().filter(item => item.kind !== "x402_challenge")
    );
    input.profileId = PUBLIC_MCP_PROFILE.id;
    input.profileVersion = PUBLIC_MCP_PROFILE.version;
    expect(
      evaluateVerificationRun(input, PUBLIC_MCP_PROFILE).summary.state
    ).toBe("passed");
  });
});

describe("cross-surface adapter contract", () => {
  it("runs AgentZ runtime and marketplace observations through the same engine", () => {
    const runtimeAdapter = {
      id: "agentz-runtime-adapter",
      version: "1.0.0",
      sourceType: "agentz_runtime" as const,
      normalize: (input: { containerId: string; imageDigest: string }) => [
        {
          id: "agentz-runtime-identity",
          kind: "runtime_identity" as const,
          availability: "observed" as const,
          capturedAt,
          provenance,
          data: {
            containerId: input.containerId,
            imageDigest: input.imageDigest,
          },
        },
      ],
    };
    const marketplaceAdapter = {
      id: "marketplace-adapter",
      version: "1.0.0",
      sourceType: "marketplace_api" as const,
      normalize: (input: { listingId: string; revision: string }) => [
        {
          id: "marketplace-listing",
          kind: "marketplace_listing" as const,
          availability: "observed" as const,
          capturedAt,
          provenance,
          data: { listingId: input.listingId, revision: input.revision },
        },
      ],
    };
    const profile = {
      id: "shared-extension-profile",
      version: "1.0.0",
      checks: [
        {
          id: "normalized-evidence-present",
          requiredObservations: [
            "runtime_identity",
            "marketplace_listing",
          ] as const,
          evaluate: ({
            observations,
          }: {
            observations: VerificationObservation[];
          }) => {
            const found = observations.filter(
              item => item.availability === "observed" && "data" in item
            );
            const complete =
              found.length === 2 &&
              found.every(item => Object.keys(item.data).length === 2);
            return {
              state: complete ? ("passed" as const) : ("failed" as const),
              reasonCodes: complete
                ? []
                : ["normalized_channel_evidence_incomplete"],
              observationIds: found.map(item => item.id),
              facts: { adapterObservationCount: found.length },
            };
          },
        },
      ],
    };
    const observations = [
      ...applyObservationAdapter(runtimeAdapter, {
        containerId: "agentz-host",
        imageDigest: "sha256:abc",
      }),
      ...applyObservationAdapter(marketplaceAdapter, {
        listingId: "listing-123",
        revision: "r7",
      }),
    ];
    const input = {
      ...runInput(observations),
      surface: "third_party_marketplace" as const,
      profileId: profile.id,
      profileVersion: profile.version,
    };
    expect(evaluateVerificationRun(input, profile).summary.state).toBe(
      "passed"
    );
    expect(observations.map(item => item.provenance.sourceType)).toEqual([
      "agentz_runtime",
      "marketplace_api",
    ]);
  });
});
