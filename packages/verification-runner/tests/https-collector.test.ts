import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BoundedPublicHttpsCollector,
  DEFAULT_COLLECTOR_LIMITS,
  type CollectorDependencies,
  type PinnedHttpsRequest,
  type PinnedHttpsResponse,
  type ReadOnlyCollectionGrantVerifier,
} from "../src/https-collector";

const fixedNow = new Date("2026-12-14T17:00:00.000Z");
const targetUrl = "https://api.example.com/mcp";
const body = Buffer.from('{"ok":true}', "utf8");

type Decision = {
  authorized: true;
  authorizationId: string;
  subjectId: string;
  targetUrl: string;
  method: "GET";
  expiresAt: string;
  authorizationReceiptId: string;
  remainingRequests: number;
};
function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    authorized: true,
    authorizationId: "grant-001",
    subjectId: "buyer-001",
    targetUrl,
    method: "GET",
    expiresAt: "2026-12-14T17:05:00.000Z",
    authorizationReceiptId: "grant-use-001",
    remainingRequests: 0,
    ...overrides,
  };
}
function verifier(
  value: Decision | { authorized: false; reasonCode: string } = decision()
): ReadOnlyCollectionGrantVerifier {
  return { authorizeAndConsume: async () => value };
}
function fakes(
  options: {
    resolved?: string[];
    resolve?: () => Promise<string[]>;
    send?: (
      request: PinnedHttpsRequest,
      signal: AbortSignal
    ) => Promise<PinnedHttpsResponse>;
  } = {}
) {
  const resolved = options.resolved ?? ["8.8.8.8"];
  const resolveCalls: string[] = [];
  const sent: PinnedHttpsRequest[] = [];
  const dependencies: CollectorDependencies = {
    resolveIPv4: async hostname => {
      resolveCalls.push(hostname);
      return options.resolve ? options.resolve() : resolved;
    },
    sendPinned: async (request, signal) => {
      sent.push(request);
      return options.send
        ? options.send(request, signal)
        : {
            statusCode: 200,
            headers: {
              "content-type": "application/json",
              "set-cookie": "secret=never-store",
              location: "https://redirect.example/",
            },
            body,
          };
    },
    now: () => new Date(fixedNow),
  };
  return { dependencies, resolveCalls, sent };
}

describe("bounded public HTTPS collector M2", () => {
  it("requires read-only authorization before DNS or transport", async () => {
    const fake = fakes();
    const collector = new BoundedPublicHttpsCollector(fake.dependencies);
    await expect(
      collector.collect(
        { observationId: "http-1", targetUrl, grant: {} },
        verifier({ authorized: false, reasonCode: "scope_not_authorized" })
      )
    ).rejects.toThrow("collection_authorization_denied:scope_not_authorized");
    expect(fake.resolveCalls).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
  });

  it("rejects target mismatch and expired grants before DNS", async () => {
    const fake = fakes();
    const collector = new BoundedPublicHttpsCollector(fake.dependencies);
    await expect(
      collector.collect(
        { observationId: "http-2", targetUrl, grant: {} },
        verifier(decision({ targetUrl: "https://other.example/mcp" }))
      )
    ).rejects.toThrow("collection_grant_scope_mismatch");
    await expect(
      collector.collect(
        { observationId: "http-3", targetUrl, grant: {} },
        verifier(decision({ expiresAt: "2026-12-14T16:59:59.000Z" }))
      )
    ).rejects.toThrow("collection_grant_expired_or_invalid");
    expect(fake.resolveCalls).toHaveLength(0);
  });

  it("rejects mixed public/private A answers and never opens a socket", async () => {
    const fake = fakes({ resolved: ["8.8.8.8", "10.0.0.8"] });
    const collector = new BoundedPublicHttpsCollector(fake.dependencies);
    await expect(
      collector.collect(
        { observationId: "http-4", targetUrl, grant: {} },
        verifier()
      )
    ).rejects.toThrow("dns_answer_contains_non_public_address");
    expect(fake.sent).toHaveLength(0);
  });

  it("connects to the pinned address, hashes the body and excludes sensitive headers", async () => {
    const fake = fakes();
    const collector = new BoundedPublicHttpsCollector(fake.dependencies);
    const result = await collector.collect(
      { observationId: "http-5", targetUrl, grant: {} },
      verifier()
    );
    expect(fake.resolveCalls).toEqual(["api.example.com"]);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].pinnedAddress).toBe("8.8.8.8");
    expect(fake.sent[0].target.hostname).toBe("api.example.com");
    expect(result.request.method).toBe("GET");
    expect(result.request.credentialsForwarded).toBe(false);
    expect(result.collector.redirectsFollowed).toBe(0);
    expect(result.response.bodyBase64).toBe(body.toString("base64"));
    expect(result.response.bodySha256).toBe(
      `sha256:${createHash("sha256").update(body).digest("hex")}`
    );
    expect(result.authorization.authorizationReceiptId).toBe("grant-use-001");
    expect(result.authorization.remainingRequests).toBe(0);
    expect(result.response.headers["set-cookie"]).toBeUndefined();
    expect(result.response.headers.location).toBeUndefined();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      id: "http-5",
      kind: "http_response",
      statusCode: 200,
      evidenceDigest: result.response.bodySha256,
    });
  });

  it("records an unpaid 402 as an x402 observation without attempting payment", async () => {
    const fake = fakes({
      send: async () => ({
        statusCode: 402,
        headers: { "PAYMENT-REQUIRED": "eyJ4NDAyVmVyc2lvbiI6Mn0=" },
        body: Buffer.from("challenge"),
      }),
    });
    const result = await new BoundedPublicHttpsCollector(
      fake.dependencies
    ).collect({ observationId: "http-6", targetUrl, grant: {} }, verifier());
    expect(fake.sent).toHaveLength(1);
    expect(result.observations.map(item => item.kind)).toEqual([
      "http_response",
      "x402_challenge",
    ]);
    expect(result.observations[1]).toMatchObject({
      statusCode: 402,
      kind: "x402_challenge",
    });
    expect(result.response.headers["payment-required"]).toBe(
      "eyJ4NDAyVmVyc2lvbiI6Mn0="
    );
  });

  it("records redirects as 3xx and never follows Location", async () => {
    const fake = fakes({
      send: async () => ({
        statusCode: 302,
        headers: { location: "https://other.example/" },
        body: Buffer.alloc(0),
      }),
    });
    const result = await new BoundedPublicHttpsCollector(
      fake.dependencies
    ).collect({ observationId: "http-7", targetUrl, grant: {} }, verifier());
    expect(fake.sent).toHaveLength(1);
    expect(result.response.statusCode).toBe(302);
    expect(result.collector.redirectsFollowed).toBe(0);
    expect(result.response.headers.location).toBeUndefined();
  });

  it("enforces response bytes, per-grant quota and per-host rate quota", async () => {
    const oversized = fakes({
      send: async () => ({
        statusCode: 200,
        headers: {},
        body: Buffer.alloc(DEFAULT_COLLECTOR_LIMITS.maxResponseBytes + 1),
      }),
    });
    await expect(
      new BoundedPublicHttpsCollector(oversized.dependencies).collect(
        { observationId: "http-8", targetUrl, grant: {} },
        verifier()
      )
    ).rejects.toThrow("response_byte_limit_exceeded");

    const single = fakes();
    const collector = new BoundedPublicHttpsCollector(single.dependencies);
    let consumed = false;
    const once: ReadOnlyCollectionGrantVerifier = {
      authorizeAndConsume: async () => {
        if (consumed)
          return { authorized: false, reasonCode: "quota_exhausted" };
        consumed = true;
        return decision({ authorizationReceiptId: "one-time-use-receipt" });
      },
    };
    await collector.collect(
      { observationId: "http-9a", targetUrl, grant: {} },
      once
    );
    await expect(
      collector.collect(
        { observationId: "http-9b", targetUrl, grant: {} },
        once
      )
    ).rejects.toThrow("collection_authorization_denied:quota_exhausted");

    const rate = fakes();
    const rateCollector = new BoundedPublicHttpsCollector(rate.dependencies);
    for (let index = 0; index < 4; index += 1) {
      await rateCollector.collect(
        { observationId: `http-rate-${index}`, targetUrl, grant: {} },
        verifier(
          decision({
            authorizationId: `grant-rate-${index}`,
            authorizationReceiptId: `receipt-rate-${index}`,
          })
        )
      );
    }
    await expect(
      rateCollector.collect(
        { observationId: "http-rate-5", targetUrl, grant: {} },
        verifier(
          decision({
            authorizationId: "grant-rate-5",
            authorizationReceiptId: "receipt-rate-5",
          })
        )
      )
    ).rejects.toThrow("collection_host_rate_limit_exceeded");
  });

  it("times out DNS resolution and does not invoke transport", async () => {
    const fake = fakes({ resolve: () => new Promise<string[]>(() => {}) });
    const collector = new BoundedPublicHttpsCollector(fake.dependencies, {
      ...DEFAULT_COLLECTOR_LIMITS,
      timeoutMs: 2,
    });
    await expect(
      collector.collect(
        { observationId: "http-10", targetUrl, grant: {} },
        verifier()
      )
    ).rejects.toThrow("collection_timeout");
    expect(fake.sent).toHaveLength(0);
  });

  it("rejects configured limits that exceed the M2 safety caps", () => {
    expect(
      () =>
        new BoundedPublicHttpsCollector(undefined, {
          ...DEFAULT_COLLECTOR_LIMITS,
          maxResponseBytes: 65 * 1024,
        })
    ).toThrow("collector_limits_outside_m2_hard_caps");
    expect(
      () =>
        new BoundedPublicHttpsCollector(undefined, {
          ...DEFAULT_COLLECTOR_LIMITS,
          maxConcurrent: 3,
        })
    ).toThrow("collector_limits_outside_m2_hard_caps");
  });
});
