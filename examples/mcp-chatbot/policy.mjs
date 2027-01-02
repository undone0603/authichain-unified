/**
 * Deterministic MCP tool policy for the reference chatbot.
 * Server-provided annotations are not authorization: the operator must
 * explicitly allowlist each tool, and this sample additionally requires
 * readOnlyHint=true. Write tools need a separate human-approval design.
 */
export function selectAllowedTools(serverTools, configuredNames) {
  if (!Array.isArray(serverTools)) throw new Error("mcp_tools_list_invalid");
  const names = [...new Set((configuredNames ?? []).filter(Boolean))];
  if (names.length === 0) throw new Error("explicit_mcp_tool_allowlist_required");

  const byName = new Map(serverTools.map((tool) => [tool.name, tool]));
  const missing = names.filter((name) => !byName.has(name));
  if (missing.length) {
    throw new Error("configured_mcp_tools_missing:" + missing.join(","));
  }

  const unsafe = names.filter((name) => byName.get(name)?.annotations?.readOnlyHint !== true);
  if (unsafe.length) {
    throw new Error("configured_mcp_tools_not_declared_read_only:" + unsafe.join(","));
  }

  return names.map((name) => byName.get(name));
}

export function formatConversation(messages) {
  if (!Array.isArray(messages)) throw new Error("messages_array_required");
  const valid = messages
    .filter((message) =>
      message &&
      (message.role === "user" || message.role === "assistant") &&
      typeof message.content === "string" &&
      message.content.trim().length > 0
    )
    .slice(-20);

  if (valid.length === 0) throw new Error("conversation_message_required");
  return valid.map(({ role, content }) => `${role.toUpperCase()}: ${content.trim()}`).join("\n\n");
}
