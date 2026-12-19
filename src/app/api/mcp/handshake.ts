/**
 * MCP methods that select the handshake response after authentication.
 * This set is not an authorization decision.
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

/**
 * Every MCP method requires a verified API key. The method name is not an input.
 * Returns an error message, or null when the caller may proceed.
 */
export function mcpAccessError(
  apiKey: string | null,
  userId: string | null,
): string | null {
  if (!apiKey) return "X-API-Key required";
  if (!userId) return "Invalid or inactive API Key";
  return null;
}
