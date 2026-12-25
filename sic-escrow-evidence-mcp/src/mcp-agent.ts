import { createRequire } from "node:module";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * A thin MCP client around the published `sic-escrow-mcp` server (the same server Claude Desktop
 * and Cursor start with `npx -y sic-escrow-mcp`). Each agent runs its own stdio server process.
 *
 * Safety defaults:
 *   - writes are off (SIC_MCP_ALLOW_WRITES=false) unless the caller passes allowWrites: true;
 *   - SIC_MAINNET is never set here, so the server refuses Base mainnet (8453) for every agent
 *     unless the operator exported SIC_MAINNET=true in their own environment;
 *   - the signing key is only passed to the child process environment and is never printed.
 */

export type AgentOptions = {
  name: string;
  rpcUrl: string;
  escrow: string;
  usdc: string;
  privateKey?: string;
  allowWrites?: boolean;
  maxTaskUsdc?: string;
  /** "npx" spawns `npx -y sic-escrow-mcp`; "local" runs the installed package's bin (same code, no network). */
  launcher?: "npx" | "local";
};

function localServerEntry(): string {
  const require = createRequire(import.meta.url);
  const pkg = require.resolve("sic-escrow-mcp/package.json");
  return path.join(path.dirname(pkg), "dist", "mcp.js");
}

export class SicMcpAgent {
  readonly name: string;
  private client: Client;
  private transport: StdioClientTransport;

  private constructor(name: string, client: Client, transport: StdioClientTransport) {
    this.name = name;
    this.client = client;
    this.transport = transport;
  }

  static async start(options: AgentOptions): Promise<SicMcpAgent> {
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      SIC_RPC_URL: options.rpcUrl,
      SIC_ESCROW_ADDRESS: options.escrow,
      SIC_USDC_ADDRESS: options.usdc,
      SIC_MCP_ALLOW_WRITES: options.allowWrites ? "true" : "false",
      SIC_MCP_MAX_TASK_USDC: options.maxTaskUsdc ?? "5",
    };
    const mainnet = process.env.SIC_MAINNET?.trim().toLowerCase();
    if (mainnet === "true" || mainnet === "1" || mainnet === "yes") env.SIC_MAINNET = "true";
    if (options.privateKey) env.SIC_PRIVATE_KEY = options.privateKey;
    if (process.env.npm_config_cache) env.npm_config_cache = process.env.npm_config_cache;

    const launcher = options.launcher ?? "local";
    const transport =
      launcher === "npx"
        ? new StdioClientTransport({ command: "npx", args: ["-y", "sic-escrow-mcp"], env, stderr: "pipe" })
        : new StdioClientTransport({ command: process.execPath, args: [localServerEntry()], env, stderr: "pipe" });
    const client = new Client({ name: `sic-evidence-${options.name}`, version: "0.1.0" });
    await client.connect(transport);
    return new SicMcpAgent(options.name, client, transport);
  }

  async listToolNames(): Promise<string[]> {
    const tools = await this.client.listTools();
    return tools.tools.map((tool) => tool.name).sort();
  }

  /** Calls one tool and returns its parsed JSON body. Throws on a tool error. */
  async call<T = Record<string, unknown>>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = (await this.client.callTool({ name: tool, arguments: args })) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
    const text = (result.content ?? []).map((part) => part.text ?? "").join("");
    if (result.isError) throw new Error(`${this.name}: ${tool} failed: ${text}`);
    try {
      return JSON.parse(text) as T;
    } catch {
      return { text } as T;
    }
  }

  async close(): Promise<void> {
    await this.client.close().catch(() => undefined);
    await this.transport.close().catch(() => undefined);
  }
}
