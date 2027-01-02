import { createHash } from "node:crypto";
import { resolve4 } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIPv4 } from "node:net";
import { checkServerIdentity } from "node:tls";
import type { VerificationObservation } from "./types";
import {
  parsePublicHttpsTarget,
  selectPinnedPublicIPv4,
  type PublicHttpsTarget,
} from "./network-policy";

export interface ReadOnlyCollectionGrantDecision {
  authorized: true;
  authorizationId: string;
  subjectId: string;
  targetUrl: string;
  method: "GET";
  expiresAt: string;
  authorizationReceiptId: string;
  remainingRequests: number;
}
export interface ReadOnlyCollectionGrantVerifier {
  /** Atomically verifies owner-bound scope and reserves/consumes one request quota. */
  authorizeAndConsume(input: {
    grant: unknown;
    targetUrl: string;
    method: "GET";
    purpose: "read_only_public_http_observation";
    requestedAt: string;
  }): Promise<
    ReadOnlyCollectionGrantDecision | { authorized: false; reasonCode: string }
  >;
}

export interface CollectorLimits {
  timeoutMs: number;
  maxResponseBytes: number;
  maxConcurrent: number;
  maxConcurrentPerHost: number;
  maxRequestsPerHostPerMinute: number;
}
export const DEFAULT_COLLECTOR_LIMITS: Readonly<CollectorLimits> = {
  timeoutMs: 5000,
  maxResponseBytes: 64 * 1024,
  maxConcurrent: 2,
  maxConcurrentPerHost: 1,
  maxRequestsPerHostPerMinute: 4,
};

export interface PinnedHttpsRequest {
  target: PublicHttpsTarget;
  pinnedAddress: string;
  timeoutMs: number;
  maxResponseBytes: number;
}
export interface PinnedHttpsResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: Buffer;
}
export interface CollectorDependencies {
  resolveIPv4(hostname: string): Promise<string[]>;
  sendPinned(
    request: PinnedHttpsRequest,
    signal: AbortSignal
  ): Promise<PinnedHttpsResponse>;
  now(): Date;
}

const safeResponseHeaders = new Set([
  "content-type",
  "content-length",
  "cache-control",
  "etag",
  "last-modified",
  "retry-after",
  "payment-required",
  "www-authenticate",
  "x402-version",
]);

function safeHeaders(input: Record<string, string>): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const normalized = key.toLowerCase();
    if (safeResponseHeaders.has(normalized))
      output[normalized] = value.slice(0, 4096);
  }
  return output;
}

function defaultResolveIPv4(hostname: string): Promise<string[]> {
  return resolve4(hostname);
}

function defaultSendPinned(
  input: PinnedHttpsRequest,
  signal: AbortSignal
): Promise<PinnedHttpsResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const succeed = (value: PinnedHttpsResponse) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = httpsRequest(
      {
        hostname: input.pinnedAddress,
        port: 443,
        servername: input.target.hostname,
        rejectUnauthorized: true,
        checkServerIdentity: (_hostname, certificate) =>
          checkServerIdentity(input.target.hostname, certificate),
        path: input.target.url.pathname || "/",
        method: "GET",
        headers: {
          Host: input.target.hostname,
          Accept: "application/json, text/plain;q=0.9, */*;q=0.1",
          "User-Agent": "AuthiChain-Verification-Runner/0.2.0",
          Connection: "close",
        },
        agent: false,
        maxHeaderSize: 8192,
      },
      response => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buffer.length;
          if (bytes > input.maxResponseBytes) {
            fail(new Error("response_byte_limit_exceeded"));
            request.destroy();
            return;
          }
          chunks.push(buffer);
        });
        response.on("error", (error: Error) => fail(error));
        response.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [key, value] of Object.entries(response.headers)) {
            if (typeof value === "string") headers[key.toLowerCase()] = value;
            else if (Array.isArray(value))
              headers[key.toLowerCase()] = value.join(", ");
          }
          succeed({
            statusCode: response.statusCode ?? 0,
            headers: safeHeaders(headers),
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    request.setTimeout(input.timeoutMs, () =>
      request.destroy(new Error("request_timeout"))
    );
    request.on("error", (error: Error) => fail(error));
    if (signal.aborted) request.destroy(new Error("collection_timeout"));
    else
      signal.addEventListener(
        "abort",
        () => request.destroy(new Error("collection_timeout")),
        { once: true }
      );
    request.end();
  });
}

const defaultDependencies: CollectorDependencies = {
  resolveIPv4: defaultResolveIPv4,
  sendPinned: defaultSendPinned,
  now: () => new Date(),
};

export interface CollectPublicHttpsInput {
  observationId: string;
  targetUrl: string;
  grant: unknown;
}

export interface CollectedHttpExchange {
  observations: VerificationObservation[];
  request: {
    method: "GET";
    url: string;
    sentHeaders: string[];
    credentialsForwarded: false;
  };
  response: {
    statusCode: number;
    headers: Record<string, string>;
    bodyBase64: string;
    bodySha256: `sha256:${string}`;
  };
  collector: {
    id: "public-https-get-collector";
    version: "0.2.0";
    pinnedIPv4: string;
    redirectsFollowed: 0;
    bytesRead: number;
    maxResponseBytes: number;
    timeoutMs: number;
  };
  authorization: {
    authorizationId: string;
    subjectId: string;
    authorizationReceiptId: string;
    remainingRequests: number;
    method: "GET";
    expiresAt: string;
  };
}

function abortPromise(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) return reject(new Error("collection_timeout"));
    signal.addEventListener(
      "abort",
      () => reject(new Error("collection_timeout")),
      { once: true }
    );
  });
}

function requireText(value: string, code: string): void {
  if (typeof value !== "string" || value.trim().length === 0)
    throw new Error(code);
}

export class BoundedPublicHttpsCollector {
  private readonly dependencies: CollectorDependencies;
  private readonly limits: CollectorLimits;
  private active = 0;
  private readonly activeByHost = new Map<string, number>();
  private readonly requestsByHost = new Map<string, number[]>();

  constructor(
    dependencies: CollectorDependencies = defaultDependencies,
    limits: CollectorLimits = DEFAULT_COLLECTOR_LIMITS
  ) {
    if (
      !Number.isInteger(limits.timeoutMs) ||
      limits.timeoutMs < 1 ||
      limits.timeoutMs > 10_000 ||
      !Number.isInteger(limits.maxResponseBytes) ||
      limits.maxResponseBytes < 1 ||
      limits.maxResponseBytes > 64 * 1024 ||
      !Number.isInteger(limits.maxConcurrent) ||
      limits.maxConcurrent < 1 ||
      limits.maxConcurrent > 2 ||
      limits.maxConcurrentPerHost !== 1 ||
      !Number.isInteger(limits.maxRequestsPerHostPerMinute) ||
      limits.maxRequestsPerHostPerMinute < 1 ||
      limits.maxRequestsPerHostPerMinute > 4
    )
      throw new Error("collector_limits_outside_m2_hard_caps");
    this.dependencies = dependencies;
    this.limits = { ...limits };
  }

  async collect(
    input: CollectPublicHttpsInput,
    grantVerifier: ReadOnlyCollectionGrantVerifier
  ): Promise<CollectedHttpExchange> {
    requireText(input.observationId, "observation_id_required");
    const target = parsePublicHttpsTarget(input.targetUrl);
    const requestedAt = this.dependencies.now();
    const decision = await grantVerifier.authorizeAndConsume({
      grant: input.grant,
      targetUrl: target.canonicalUrl,
      method: "GET",
      purpose: "read_only_public_http_observation",
      requestedAt: requestedAt.toISOString(),
    });
    if (!decision.authorized)
      throw new Error(`collection_authorization_denied:${decision.reasonCode}`);
    requireText(decision.authorizationId, "authorization_id_required");
    requireText(decision.subjectId, "authorization_subject_required");
    requireText(
      decision.authorizationReceiptId,
      "authorization_receipt_required"
    );
    if (
      !Number.isInteger(decision.remainingRequests) ||
      decision.remainingRequests < 0 ||
      decision.remainingRequests > 3
    ) {
      throw new Error("collection_grant_remaining_quota_invalid");
    }
    if (
      decision.targetUrl !== target.canonicalUrl ||
      decision.method !== "GET"
    ) {
      throw new Error("collection_grant_scope_mismatch");
    }
    const expiresAt = Date.parse(decision.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= requestedAt.getTime()) {
      throw new Error("collection_grant_expired_or_invalid");
    }
    const nowMs = requestedAt.getTime();
    const priorHostUse = (
      this.requestsByHost.get(target.hostname) ?? []
    ).filter(time => time > nowMs - 60_000);
    if (priorHostUse.length >= this.limits.maxRequestsPerHostPerMinute) {
      throw new Error("collection_host_rate_limit_exceeded");
    }
    if (this.active >= this.limits.maxConcurrent)
      throw new Error("collection_global_concurrency_limit_exceeded");
    if (
      (this.activeByHost.get(target.hostname) ?? 0) >=
      this.limits.maxConcurrentPerHost
    ) {
      throw new Error("collection_host_concurrency_limit_exceeded");
    }

    if (
      !this.requestsByHost.has(target.hostname) &&
      this.requestsByHost.size >= 1_000
    ) {
      for (const [host, times] of this.requestsByHost) {
        const live = times.filter(time => time > nowMs - 60_000);
        if (live.length === 0) this.requestsByHost.delete(host);
        else this.requestsByHost.set(host, live);
      }
      if (
        this.requestsByHost.size >= 1_000 &&
        !this.requestsByHost.has(target.hostname)
      ) {
        throw new Error("collector_host_state_capacity_exceeded");
      }
    }
    this.requestsByHost.set(target.hostname, [...priorHostUse, nowMs]);
    this.active += 1;
    this.activeByHost.set(
      target.hostname,
      (this.activeByHost.get(target.hostname) ?? 0) + 1
    );
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.limits.timeoutMs);

    try {
      const resolvePromise = isIPv4(target.hostname)
        ? Promise.resolve([])
        : this.dependencies.resolveIPv4(target.hostname);
      const resolved = await Promise.race([
        resolvePromise,
        abortPromise(controller.signal),
      ]);
      const pinnedAddress = selectPinnedPublicIPv4(target.hostname, resolved);
      const response = await this.dependencies.sendPinned(
        {
          target,
          pinnedAddress,
          timeoutMs: this.limits.timeoutMs,
          maxResponseBytes: this.limits.maxResponseBytes,
        },
        controller.signal
      );
      if (
        !Number.isInteger(response.statusCode) ||
        response.statusCode < 100 ||
        response.statusCode > 599
      ) {
        throw new Error("collector_http_status_invalid");
      }
      if (
        !Buffer.isBuffer(response.body) ||
        response.body.length > this.limits.maxResponseBytes
      ) {
        throw new Error("response_byte_limit_exceeded");
      }
      const headers = safeHeaders(response.headers);
      const digest =
        `sha256:${createHash("sha256").update(response.body).digest("hex")}` as const;
      const capturedAt = this.dependencies.now().toISOString();
      const provenance = {
        adapterId: "public-https-get-collector",
        adapterVersion: "0.2.0",
        sourceType: "http_transport" as const,
      };
      const observations: VerificationObservation[] = [
        {
          id: input.observationId,
          kind: "http_response",
          availability: "observed",
          capturedAt,
          provenance,
          evidenceDigest: digest,
          statusCode: response.statusCode,
          ...(headers["content-type"]
            ? { contentType: headers["content-type"] }
            : {}),
          headers,
        },
      ];
      if (response.statusCode === 402) {
        observations.push({
          id: `${input.observationId}:x402`,
          kind: "x402_challenge",
          availability: "observed",
          capturedAt,
          provenance,
          evidenceDigest: digest,
          statusCode: response.statusCode,
          headers,
        });
      }
      return {
        observations,
        request: {
          method: "GET",
          url: target.canonicalUrl,
          sentHeaders: ["accept", "user-agent", "host", "connection"],
          credentialsForwarded: false,
        },
        response: {
          statusCode: response.statusCode,
          headers,
          bodyBase64: response.body.toString("base64"),
          bodySha256: digest,
        },
        collector: {
          id: "public-https-get-collector",
          version: "0.2.0",
          pinnedIPv4: pinnedAddress,
          redirectsFollowed: 0,
          bytesRead: response.body.length,
          maxResponseBytes: this.limits.maxResponseBytes,
          timeoutMs: this.limits.timeoutMs,
        },
        authorization: {
          authorizationId: decision.authorizationId,
          subjectId: decision.subjectId,
          authorizationReceiptId: decision.authorizationReceiptId,
          remainingRequests: decision.remainingRequests,
          method: "GET",
          expiresAt: decision.expiresAt,
        },
      };
    } finally {
      clearTimeout(timeout);
      this.active = Math.max(0, this.active - 1);
      const hostActive = Math.max(
        0,
        (this.activeByHost.get(target.hostname) ?? 1) - 1
      );
      if (hostActive === 0) this.activeByHost.delete(target.hostname);
      else this.activeByHost.set(target.hostname, hostActive);
    }
  }
}
