import { handleMcpRequest } from "./src/mcp-handler.mjs";
import { executeMcpReadOnlyEvidence } from "./src/mcp-readonly-evidence.mjs";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/_isolated/evidence") {
      if (env.MCP_ISOLATED_READ_ONLY !== "true") {
        return new Response(JSON.stringify({ error: "Not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
      if (request.method !== "GET") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), {
          status: 405,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
      try {
        const evidence = await executeMcpReadOnlyEvidence(env);
        return new Response(JSON.stringify(evidence, null, 2), {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        });
      } catch (error) {
        return new Response(JSON.stringify({
          outcome: "BLOCKED",
          error: error instanceof Error ? error.message : String(error),
          externalTaskSent: false,
          independentAcceptance: false,
        }), {
          status: 502,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
    }
    if (url.pathname === "/health") {
      return new Response(JSON.stringify({ ok: true, service: "reqbin-rest-mcp" }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      return handleMcpRequest(request, env);
    }
    return new Response(JSON.stringify({ error: "Not found", mcp: "/mcp", health: "/health" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  },
};
