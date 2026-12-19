/**
 * MCP methods that are a public protocol handshake, not a permission check.
 * The set is fixed in source. Do not build it from the request.
 */
export const MCP_HANDSHAKE_METHODS = [
  "initialize",
  "notifications/initialized",
] as const;

const MCP_HANDSHAKE_METHOD_SET: ReadonlySet<string> = new Set(
  MCP_HANDSHAKE_METHODS,
);

export function isMcpHandshake(method: unknown): boolean {
  return typeof method === "string" && MCP_HANDSHAKE_METHOD_SET.has(method);
}
