import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openai } from "@ai-sdk/openai";
import { dynamicTool, generateText, jsonSchema, stepCountIs } from "ai";
import { formatConversation, selectAllowedTools } from "./policy.mjs";

const DEFAULT_MCP_URL = "https://authichain.com/mcp/free";
const AUTHICHAIN_FREE_TOOLS = [
  "verify_record",
  "dpp_readiness_check",
  "scan_living_qr",
  "verify_attestation",
];

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name}_required`);
  return value;
}

function parseEndpoint(raw) {
  const endpoint = new URL(raw);
  const localHttp = endpoint.protocol === "http:" &&
    ["127.0.0.1", "localhost", "::1"].includes(endpoint.hostname);
  if (endpoint.protocol !== "https:" && !localHttp) {
    throw new Error("MCP_SERVER_URL_must_use_https_except_loopback");
  }
  if (endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("MCP_SERVER_URL_must_not_embed_credentials_or_fragment");
  }
  return endpoint;
}

async function readJson(req, maxBytes = 32 * 1024) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > maxBytes) throw new Error("request_too_large");
  }
  return JSON.parse(raw);
}

function json(res, status, value) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(value));
}

async function main() {
  requiredEnv("OPENAI_API_KEY");
  const endpoint = parseEndpoint(process.env.MCP_SERVER_URL || DEFAULT_MCP_URL);
  const isAuthiChainFreeEndpoint =
    endpoint.origin === "https://authichain.com" && endpoint.pathname === "/mcp/free";
  const configuredNames = (process.env.MCP_ALLOWED_TOOLS ||
    (isAuthiChainFreeEndpoint ? AUTHICHAIN_FREE_TOOLS.join(",") : ""))
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

  if (configuredNames.length === 0) {
    throw new Error("MCP_ALLOWED_TOOLS_required_for_non_default_server");
  }

  const headers = {};
  if (process.env.MCP_BEARER_TOKEN) {
    headers.Authorization = `Bearer ${process.env.MCP_BEARER_TOKEN}`;
  }

  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers },
  });
  const client = new Client(
    { name: "authichain-mcp-chatbot-reference", version: "1.0.0" },
    { capabilities: {} },
  );

  await client.connect(transport);
  const discovered = await client.listTools();
  const allowedTools = selectAllowedTools(discovered.tools, configuredNames);

  const aiTools = Object.fromEntries(
    allowedTools.map((serverTool) => {
      if (!serverTool.inputSchema || typeof serverTool.inputSchema !== "object") {
        throw new Error(`mcp_tool_schema_missing:${serverTool.name}`);
      }
      return [
        serverTool.name,
        dynamicTool({
          description: serverTool.description || `Call MCP tool ${serverTool.name}`,
          inputSchema: jsonSchema(serverTool.inputSchema),
          execute: async (input) => {
            const result = await client.callTool({
              name: serverTool.name,
              arguments: input,
            });
            return result;
          },
        }),
      ];
    }),
  );

  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 3030);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${host}:${port}`);

    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
      });
      res.end(html);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/tools") {
      json(res, 200, {
        server: discovered.serverInfo || null,
        tools: allowedTools.map(({ name, description }) => ({ name, description })),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/chat") {
      try {
        const body = await readJson(req);
        const prompt = formatConversation(body.messages);
        const result = await generateText({
          model: openai(process.env.OPENAI_MODEL || "gpt-4.1-mini"),
          system:
            "You are an assistant connected to a remote MCP server. Use only the supplied tools. " +
            "Describe tool results accurately, distinguish source claims from independently verified facts, " +
            "and say when a tool cannot establish an answer. Never claim a tool ran unless it returned a result.",
          prompt,
          tools: aiTools,
          stopWhen: stepCountIs(5),
        });
        json(res, 200, {
          text: result.text,
          toolCalls: (result.steps || []).flatMap((step) =>
            (step.toolCalls || []).map((call) => ({ name: call.toolName })),
          ),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = message === "request_too_large" ? 413 : 400;
        json(res, status, { error: message });
      }
      return;
    }

    json(res, 404, { error: "not_found" });
  });

  server.listen(port, host, () => {
    console.log(`MCP chatbot ready at http://${host}:${port}`);
    console.log(`MCP server: ${endpoint.origin}${endpoint.pathname}`);
    console.log(`Allowed read-only tools: ${allowedTools.map((tool) => tool.name).join(", ")}`);
  });

  const shutdown = async () => {
    server.close();
    await client.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error("MCP chatbot startup failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
