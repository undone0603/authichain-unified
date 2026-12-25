import { SicMcpAgent } from "./mcp-agent.ts";

/**
 * Scripted version of what Claude Desktop or Cursor does with the config in README.md:
 * start `npx -y sic-escrow-mcp`, list the SIC tasks, and read one. Read-only: no key is passed and
 * SIC_MCP_ALLOW_WRITES is forced to false. Base mainnet (8453) is refused unless you export
 * SIC_MAINNET=true yourself; the server enforces that check.
 *
 *   SIC_RPC_URL=... SIC_ESCROW_ADDRESS=... SIC_USDC_ADDRESS=... [SIC_MAINNET=true] npm run list -- [taskId]
 */

const rpcUrl = process.env.SIC_RPC_URL ?? "https://mainnet.base.org";
const escrow = process.env.SIC_ESCROW_ADDRESS ?? "0x6a156bb17046cb941b79ac7691b242163f98a472";
const usdc = process.env.SIC_USDC_ADDRESS ?? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const launcher = process.env.SIC_LAUNCHER === "local" ? "local" : "npx";

const agent = await SicMcpAgent.start({ name: "reader", rpcUrl, escrow, usdc, allowWrites: false, launcher });
try {
  console.log(`Server: ${launcher === "npx" ? "npx -y sic-escrow-mcp" : "local sic-escrow-mcp bin"} (read-only, no key)`);
  const config = await agent.call<Record<string, unknown>>("sic_config");
  console.log(
    `Escrow ${String(config.escrow)} on chain ${String(config.chainId)}, version ${String(config.version)}, fee ${String(config.feeBps)} bps, writesEnabled=${String(config.writesEnabled)}, signer=${String(config.signer)}`,
  );
  const tasks = await agent.call<{ id: string; status: string; amountUsdc: string; worker: string; deadlineUnixSeconds: string }[]>(
    "sic_list_tasks",
  );
  console.log(`sic_list_tasks: ${tasks.length} task(s)`);
  for (const task of tasks) {
    console.log(`  #${task.id.padEnd(3)} ${task.status.padEnd(10)} ${task.amountUsdc.padStart(12)} USDC  worker ${task.worker}`);
  }
  const open = tasks.filter((task) => task.status === "Open");
  console.log(`Open tasks: ${open.length ? open.map((task) => `#${task.id}`).join(", ") : "none"}`);
  const pick = process.argv[2] ?? open[0]?.id ?? tasks[tasks.length - 1]?.id;
  if (pick) {
    const task = await agent.call<Record<string, unknown>>("sic_read_task", { taskId: pick });
    console.log(`sic_read_task #${pick}:`);
    for (const key of ["statusName", "poster", "worker", "amountUsdc", "deadline", "feeBpsSnapshot", "specHash", "resultHash"]) {
      console.log(`  ${key.padEnd(15)} ${String(task[key])}`);
    }
  }
} finally {
  await agent.close();
}
