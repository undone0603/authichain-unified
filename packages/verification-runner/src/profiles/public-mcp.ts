import type {
  VerificationCheckContext,
  VerificationCheckDefinition,
  VerificationCheckOutcome,
  VerificationObservation,
  VerificationProfile,
} from "../types";
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
const validRpcId = (v: unknown): v is string | number =>
  typeof v === "string" || (typeof v === "number" && Number.isInteger(v));
function result(
  state: "passed" | "failed",
  item: VerificationObservation,
  reasons: string[],
  facts: Record<string, string | number | boolean | null> = {}
): VerificationCheckOutcome {
  return { state, reasonCodes: reasons, observationIds: [item.id], facts };
}
function observation(
  ctx: VerificationCheckContext,
  kind: VerificationObservation["kind"]
) {
  return ctx.observations.find(
    item => item.kind === kind && item.availability === "observed"
  );
}
function rpc(response: unknown, id?: string | number | null): string[] {
  if (!record(response)) return ["jsonrpc_response_not_object"];
  const reasons: string[] = [];
  if (response.jsonrpc !== "2.0") reasons.push("jsonrpc_version_invalid");
  if (!validRpcId(response.id))
    reasons.push("jsonrpc_response_id_missing_or_invalid");
  if (id !== undefined && response.id !== id)
    reasons.push("jsonrpc_request_id_mismatch");
  if ("error" in response) reasons.push("jsonrpc_error_response");
  if (!record(response.result)) reasons.push("jsonrpc_result_missing");
  return reasons;
}
function modernRequest(
  request: unknown,
  method: string,
  id?: string | number | null
): string[] {
  if (!record(request)) return ["mcp_request_not_object"];
  const reasons: string[] = [];
  if (request.jsonrpc !== "2.0")
    reasons.push("mcp_request_jsonrpc_version_invalid");
  if (request.method !== method) reasons.push("mcp_request_method_mismatch");
  if (!validRpcId(request.id))
    reasons.push("mcp_request_id_missing_or_invalid");
  if (id !== undefined && request.id !== id)
    reasons.push("mcp_request_id_mismatch");
  const params = record(request.params) ? request.params : {};
  const meta = record(params._meta) ? params._meta : {};
  if (meta["io.modelcontextprotocol/protocolVersion"] !== "2026-07-28")
    reasons.push("mcp_request_protocol_version_missing_or_wrong");
  if (!record(meta["io.modelcontextprotocol/clientCapabilities"]))
    reasons.push("mcp_client_capabilities_missing");
  if (
    meta["io.modelcontextprotocol/clientInfo"] !== undefined &&
    !record(meta["io.modelcontextprotocol/clientInfo"])
  )
    reasons.push("mcp_client_info_invalid");
  return reasons;
}

const http: VerificationCheckDefinition = {
  id: "http-response-2xx",
  requiredObservations: ["http_response"],
  evaluate(ctx) {
    const item = observation(ctx, "http_response");
    if (
      !item ||
      item.kind !== "http_response" ||
      item.availability !== "observed"
    )
      throw new Error("http_observation_missing");
    const ok = item.statusCode >= 200 && item.statusCode < 300;
    return result(
      ok ? "passed" : "failed",
      item,
      ok ? [] : ["http_status_not_success"],
      { statusCode: item.statusCode, contentType: item.contentType ?? null }
    );
  },
};

const discover: VerificationCheckDefinition = {
  id: "mcp-stateless-server-discover",
  requiredObservations: ["mcp_discover"],
  evaluate(ctx) {
    const item = observation(ctx, "mcp_discover");
    if (
      !item ||
      item.kind !== "mcp_discover" ||
      item.availability !== "observed"
    )
      throw new Error("mcp_discover_observation_missing");
    const reasons = [
      ...modernRequest(item.request, "server/discover", item.requestId),
      ...rpc(item.response, item.requestId),
    ];
    const response = record(item.response) ? item.response : {};
    const value = record(response.result) ? response.result : {};
    const versions = value.supportedVersions;
    if (!Array.isArray(versions) || !versions.includes("2026-07-28"))
      reasons.push("mcp_supported_protocol_versions_missing");
    if (!record(value.capabilities))
      reasons.push("mcp_server_capabilities_missing");
    if (value.resultType !== "complete")
      reasons.push("mcp_discover_result_type_invalid");
    if (
      value.cacheScope !== undefined &&
      value.cacheScope !== "public" &&
      value.cacheScope !== "private"
    )
      reasons.push("mcp_discover_cache_scope_invalid");
    if (
      value.ttlMs !== undefined &&
      (!Number.isInteger(value.ttlMs) || Number(value.ttlMs) < 0)
    )
      reasons.push("mcp_discover_ttl_invalid");
    return result(reasons.length ? "failed" : "passed", item, reasons, {
      supports20260728:
        Array.isArray(versions) && versions.includes("2026-07-28"),
    });
  },
};
const modernTools: VerificationCheckDefinition = {
  id: "mcp-stateless-tools-list",
  requiredObservations: ["mcp_tools_list"],
  evaluate(ctx) {
    const item = observation(ctx, "mcp_tools_list");
    if (
      !item ||
      item.kind !== "mcp_tools_list" ||
      item.availability !== "observed"
    )
      throw new Error("mcp_tools_list_observation_missing");
    const reasons = [
      ...modernRequest(item.request, "tools/list", item.requestId),
      ...rpc(item.response, item.requestId),
    ];
    const response = record(item.response) ? item.response : {};
    const value = record(response.result) ? response.result : {};
    const tools = value.tools;
    if (typeof value.resultType !== "string" || !value.resultType)
      reasons.push("mcp_tools_result_type_missing");
    if (!Array.isArray(tools)) reasons.push("mcp_tools_array_missing");
    const names = new Set<string>();
    if (Array.isArray(tools))
      for (const [index, candidate] of tools.entries()) {
        if (!record(candidate) || !text(candidate.name)) {
          reasons.push(`mcp_tool_${index}_name_invalid`);
          continue;
        }
        if (names.has(candidate.name)) reasons.push("mcp_tool_name_duplicate");
        names.add(candidate.name);
        if (
          !record(candidate.inputSchema) ||
          candidate.inputSchema.type !== "object"
        )
          reasons.push(`mcp_tool_${index}_input_schema_invalid`);
        if (
          candidate.description !== undefined &&
          typeof candidate.description !== "string"
        )
          reasons.push(`mcp_tool_${index}_description_invalid`);
      }
    return result(reasons.length ? "failed" : "passed", item, reasons, {
      toolCount: Array.isArray(tools) ? tools.length : 0,
      resultType: text(value.resultType) ? value.resultType : null,
    });
  },
};

const initializeLegacy: VerificationCheckDefinition = {
  id: "mcp-legacy-initialize",
  requiredObservations: ["mcp_initialize"],
  evaluate(ctx) {
    const item = observation(ctx, "mcp_initialize");
    if (
      !item ||
      item.kind !== "mcp_initialize" ||
      item.availability !== "observed"
    )
      throw new Error("mcp_initialize_observation_missing");
    const reasons = rpc(item.response, item.requestId);
    const response = record(item.response) ? item.response : {};
    const value = record(response.result) ? response.result : {};
    const server = record(value.serverInfo) ? value.serverInfo : {};
    if (!text(value.protocolVersion))
      reasons.push("mcp_protocol_version_missing");
    if (!record(value.capabilities)) reasons.push("mcp_capabilities_missing");
    if (!text(server.name) || !text(server.version))
      reasons.push("mcp_server_info_missing");
    return result(reasons.length ? "failed" : "passed", item, reasons, {
      protocolVersion: text(value.protocolVersion)
        ? value.protocolVersion
        : null,
    });
  },
};
function header(
  headers: Record<string, string> | undefined,
  name: string
): string | undefined {
  const entry = Object.entries(headers ?? {}).find(
    ([key]) => key.toLowerCase() === name.toLowerCase()
  );
  return entry?.[1];
}
function decodePaymentRequired(value: string): unknown {
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1)
    throw new Error("x402_payment_required_header_invalid_base64");
  const binary = atob(
    normalized + "=".repeat((4 - (normalized.length % 4)) % 4)
  );
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
const x402V2: VerificationCheckDefinition = {
  id: "x402-v2-http-payment-required",
  requiredObservations: ["x402_challenge"],
  evaluate(ctx) {
    const item = observation(ctx, "x402_challenge");
    if (
      !item ||
      item.kind !== "x402_challenge" ||
      item.availability !== "observed"
    )
      throw new Error("x402_observation_missing");
    const reasons: string[] = [];
    if (item.statusCode !== 402) reasons.push("x402_unpaid_status_not_402");
    const encoded = header(item.headers, "PAYMENT-REQUIRED");
    let payload: unknown = null;
    if (!text(encoded)) reasons.push("x402_payment_required_header_missing");
    else {
      try {
        payload = decodePaymentRequired(encoded);
      } catch {
        reasons.push("x402_payment_required_payload_invalid");
      }
    }
    const value = record(payload) ? payload : {};
    if (value.x402Version !== 2) reasons.push("x402_version_not_2");
    const resource = record(value.resource) ? value.resource : {};
    if (!text(resource.url) || !/^https:\/\//i.test(resource.url))
      reasons.push("x402_resource_url_invalid");
    const accepts = value.accepts;
    if (!Array.isArray(accepts) || accepts.length === 0)
      reasons.push("x402_accepts_missing");
    if (Array.isArray(accepts))
      for (const [index, choice] of accepts.entries()) {
        if (!record(choice)) {
          reasons.push(`x402_accept_${index}_invalid`);
          continue;
        }
        if (!text(choice.scheme))
          reasons.push(`x402_accept_${index}_scheme_missing`);
        if (!text(choice.network))
          reasons.push(`x402_accept_${index}_network_missing`);
        if (!text(choice.amount) || !/^\d+$/.test(choice.amount))
          reasons.push(`x402_accept_${index}_amount_invalid`);
        if (!text(choice.asset))
          reasons.push(`x402_accept_${index}_asset_missing`);
        if (!text(choice.payTo))
          reasons.push(`x402_accept_${index}_payto_missing`);
        if (
          !Number.isInteger(choice.maxTimeoutSeconds) ||
          Number(choice.maxTimeoutSeconds) <= 0
        )
          reasons.push(`x402_accept_${index}_timeout_invalid`);
      }
    const first =
      Array.isArray(accepts) && record(accepts[0]) ? accepts[0] : {};
    return result(reasons.length ? "failed" : "passed", item, reasons, {
      statusCode: item.statusCode,
      x402Version: value.x402Version === 2 ? 2 : null,
      network: text(first.network) ? first.network : null,
      atomicAmount: text(first.amount) ? first.amount : null,
    });
  },
};
const legacyTools: VerificationCheckDefinition = {
  id: "mcp-legacy-tools-list",
  requiredObservations: ["mcp_tools_list"],
  evaluate(ctx) {
    const item = observation(ctx, "mcp_tools_list");
    if (
      !item ||
      item.kind !== "mcp_tools_list" ||
      item.availability !== "observed"
    )
      throw new Error("mcp_tools_list_observation_missing");
    const reasons = rpc(item.response, item.requestId);
    const response = record(item.response) ? item.response : {};
    const value = record(response.result) ? response.result : {};
    const tools = value.tools;
    if (!Array.isArray(tools)) reasons.push("mcp_tools_array_missing");
    const names = new Set<string>();
    if (Array.isArray(tools))
      for (const [index, candidate] of tools.entries()) {
        if (!record(candidate) || !text(candidate.name)) {
          reasons.push(`mcp_tool_${index}_name_invalid`);
          continue;
        }
        if (names.has(candidate.name)) reasons.push("mcp_tool_name_duplicate");
        names.add(candidate.name);
        if (
          !record(candidate.inputSchema) ||
          candidate.inputSchema.type !== "object"
        )
          reasons.push(`mcp_tool_${index}_input_schema_invalid`);
      }
    return result(reasons.length ? "failed" : "passed", item, reasons, {
      toolCount: Array.isArray(tools) ? tools.length : 0,
    });
  },
};

const modernChecks = [http, discover, modernTools] as const;
export const PUBLIC_MCP_PROFILE: VerificationProfile = {
  id: "mcp-stateless-conformance",
  version: "2026-07-28",
  checks: modernChecks,
};
export const MCP_LEGACY_INITIALIZE_PROFILE: VerificationProfile = {
  id: "mcp-legacy-initialize-conformance",
  version: "2025-11-25",
  checks: [http, initializeLegacy, legacyTools],
};
export const AUTHICHAIN_PUBLIC_MCP_X402_PROFILE: VerificationProfile = {
  id: "authichain-public-mcp-x402-v2-http",
  version: "1.0.0",
  checks: [...modernChecks, x402V2],
};
