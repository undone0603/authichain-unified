import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertLocalRpc } from "../src/anvil.ts";
import { SicMcpAgent } from "../src/mcp-agent.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 18645;
const RPC = `http://127.0.0.1:${PORT}`;
const hasAnvil = spawnSync("anvil", ["--version"]).status === 0;
let anvil: ChildProcess | null = null;

before(async () => {
  if (!hasAnvil) return;
  // A local chain that reports chain id 8453, i.e. looks like Base mainnet. No real network is touched.
  anvil = spawn("anvil", ["--host", "127.0.0.1", "--port", String(PORT), "--chain-id", "8453", "--silent"], { stdio: "ignore" });
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' });
      if (res.ok) return;
    } catch {
      /* not ready */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(() => {
  anvil?.kill();
});

test("demo refuses a non-local RPC before loading the Anvil keys", () => {
  assert.throws(() => assertLocalRpc("https://mainnet.base.org"), /only runs against a local RPC/);
  assert.doesNotThrow(() => assertLocalRpc("http://127.0.0.1:18545"));
});

test("sic-escrow-mcp refuses chain 8453 unless SIC_MAINNET=true", { skip: !hasAnvil && "anvil not on PATH" }, async () => {
  const saved = process.env.SIC_MAINNET;
  delete process.env.SIC_MAINNET;
  const agent = await SicMcpAgent.start({
    name: "guard",
    rpcUrl: RPC,
    escrow: "0x6a156bb17046cb941b79ac7691b242163f98a472",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  });
  try {
    await assert.rejects(agent.call("sic_list_tasks"), /SIC_MAINNET=true/);
  } finally {
    await agent.close();
    if (saved !== undefined) process.env.SIC_MAINNET = saved;
  }
});

test("write tools are dry-run by default (no key, writes not enabled)", { skip: !hasAnvil && "anvil not on PATH" }, async () => {
  process.env.SIC_MAINNET = "true"; // the local 8453 chain has no escrow code; the dry-run check runs before any read of it
  const agent = await SicMcpAgent.start({
    name: "dry",
    rpcUrl: RPC,
    escrow: "0x6a156bb17046cb941b79ac7691b242163f98a472",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  });
  try {
    const out = await agent.call<{ dryRun?: boolean }>("sic_claim", { taskId: "1" });
    assert.equal(out.dryRun, true);
  } finally {
    await agent.close();
    delete process.env.SIC_MAINNET;
  }
});

test("recorded demo output contains no private keys", { skip: !existsSync(path.join(ROOT, "demo-output.txt")) && "run npm run demo first" }, () => {
  const text = readFileSync(path.join(ROOT, "demo-output.txt"), "utf8");
  const anvilSrc = readFileSync(path.join(ROOT, "src/anvil.ts"), "utf8");
  const keys = [...anvilSrc.matchAll(/0x[0-9a-fA-F]{64}/g)].map((m) => m[0].slice(2).toLowerCase());
  keys.push("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  assert.ok(keys.length >= 3);
  for (const key of keys) assert.equal(text.toLowerCase().includes(key), false, "a key appears in demo-output.txt");
  assert.match(text, /DEMO PASSED/);
  assert.match(text, /\[FAIL\] file report\.md sha256/);
  assert.match(text, /refuses sic_accept/);
});
