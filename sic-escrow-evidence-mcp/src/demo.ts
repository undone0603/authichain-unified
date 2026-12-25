import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, getAddress, http, type Address } from "viem";
import { createSicReader, formatUnitsExact, type SicReader } from "sic-escrow-mcp";
import { LOCAL_CHAIN_IDS, assertLocalRpc } from "./anvil.ts";
import { buildManifest, manifestText, sha256Hex, verifyDelivery, type TaskBinding } from "./manifest.ts";
import { SicMcpAgent } from "./mcp-agent.ts";

/**
 * Local Anvil two-agent demo, run through two `sic-escrow-mcp` MCP servers (one per agent) plus a
 * read-only third server that plays the Claude Desktop / Cursor role.
 *
 * Scenario A: poster posts an open task, worker claims it, delivers files plus a SHA-256 evidence
 * manifest and submits the manifest; poster verifies the manifest against the on-chain resultHash and
 * the delivered bytes, then calls sic_accept, which releases the payout.
 *
 * Scenario B (negative): poster hires the worker with postAndAssign, worker submits a manifest, one
 * delivered file is altered after submission; verification fails, so the poster does not accept and
 * opens a dispute instead (doing nothing would let anyone finalize after the review window).
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TASK_USDC = "5";

type Deploy = { usdc: Address; escrow: Address };

function readDeploy(sicDir: string): Deploy {
  const candidates = LOCAL_CHAIN_IDS.map((id) => path.join(sicDir, `broadcast/DeployLocal.s.sol/${id}/run-latest.json`));
  const file = candidates.find((candidate) => existsSync(candidate));
  if (!file) throw new Error(`No DeployLocal broadcast found under ${sicDir}/broadcast. Run scripts/demo.sh.`);
  const json = JSON.parse(readFileSync(file, "utf8")) as {
    transactions?: { transactionType?: string; contractName?: string; contractAddress?: string | null }[];
  };
  const creates = (json.transactions ?? []).filter((tx) => tx.transactionType === "CREATE");
  const usdc = creates.find((tx) => tx.contractName === "MockUSDC")?.contractAddress;
  const escrow = creates.find((tx) => tx.contractName === "SICEscrow")?.contractAddress;
  if (!usdc || !escrow) throw new Error(`${file} is missing MockUSDC or SICEscrow.`);
  return { usdc: getAddress(usdc), escrow: getAddress(escrow) };
}

async function balances(reader: SicReader, who: Record<string, Address>): Promise<Record<string, bigint>> {
  const out: Record<string, bigint> = {};
  for (const [label, address] of Object.entries(who)) out[label] = await reader.balanceOf(address);
  return out;
}

let SYMBOL = "USDC";

function printBalances(title: string, now: Record<string, bigint>, before?: Record<string, bigint>): void {
  console.log(`  ${title}`);
  for (const [label, value] of Object.entries(now)) {
    const delta = before ? value - before[label] : null;
    const deltaText =
      delta === null ? "" : `  (${delta >= 0n ? "+" : "-"}${formatUnitsExact(delta >= 0n ? delta : -delta, 6)})`;
    console.log(`    ${label.padEnd(9)} ${formatUnitsExact(value, 6).padStart(16)} ${SYMBOL}${deltaText}`);
  }
}

function printChecks(result: ReturnType<typeof verifyDelivery>): void {
  for (const check of result.checks) console.log(`    [${check.ok ? "ok  " : "FAIL"}] ${check.name}: ${check.detail}`);
}

function writeDelivery(dir: string, taskId: string, note: string): string[] {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const report = [
    `# Task ${taskId} delivery`,
    "",
    "SIC locks USDC until the poster accepts the result. On acceptance the worker is paid the amount",
    "minus the 0.50% protocol fee that was snapshotted when the task was posted.",
    "",
    note,
    "",
  ].join("\n");
  writeFileSync(path.join(dir, "report.md"), report);
  writeFileSync(
    path.join(dir, "data.json"),
    `${JSON.stringify({ taskId, feeBps: 50, amountUsdc: TASK_USDC, workerNetUsdc: "4.975" }, null, 2)}\n`,
  );
  return ["report.md", "data.json"];
}

async function main(): Promise<void> {
  const rpcUrl = process.env.SIC_RPC_URL ?? "http://127.0.0.1:18545";
  const sicDir = process.env.SIC_ESCROW_DIR ?? path.join(ROOT, ".cache/sic-escrow");
  assertLocalRpc(rpcUrl);
  const chainId = await createPublicClient({ transport: http(rpcUrl) }).getChainId();
  if (!LOCAL_CHAIN_IDS.includes(chainId)) {
    throw new Error(`Demo uses public Anvil keys and only runs on local Anvil. Refusing chain id ${chainId}.`);
  }
  const { ANVIL } = await import("./anvil.ts");
  const { usdc, escrow } = readDeploy(sicDir);
  const reader = await createSicReader({ rpcUrl, escrow, usdc });
  const config = await reader.readConfig();
  SYMBOL = `${await reader.symbol()} (mock)`;
  const who = {
    Poster: getAddress(ANVIL.poster.address),
    Worker: getAddress(ANVIL.worker.address),
    Treasury: getAddress(config.feeRecipient),
    Escrow: escrow,
  };
  const base = { rpcUrl, escrow, usdc, maxTaskUsdc: TASK_USDC };

  const board = await SicMcpAgent.start({ ...base, name: "board" }); // read-only, no key
  const poster = await SicMcpAgent.start({ ...base, name: "poster", privateKey: ANVIL.poster.privateKey, allowWrites: true });
  const worker = await SicMcpAgent.start({ ...base, name: "worker", privateKey: ANVIL.worker.privateKey, allowWrites: true });

  let failed = false;
  try {
    console.log("SIC evidence-manifest demo (local Anvil, sic-escrow-mcp over MCP stdio)");
    console.log(`Chain     ${chainId}`);
    console.log(`Escrow    ${escrow}`);
    console.log(`MockUSDC  ${usdc}`);
    console.log(`Poster    ${who.Poster} (Anvil #3)`);
    console.log(`Worker    ${who.Worker} (Anvil #4)`);
    console.log(`Treasury  ${who.Treasury} (Anvil #1, fee ${config.feeBps} bps)`);
    const tools = await board.listToolNames();
    console.log(`MCP tools ${tools.join(", ")}`);

    const readOnly = await board.call<{ writesEnabled?: boolean }>("sic_config");
    console.log(`Read-only board server: writesEnabled=${String(readOnly.writesEnabled)}`);
    const dry = await board.call<{ dryRun?: boolean }>("sic_post_task", { amountUsdc: TASK_USDC, inSeconds: "3600", spec: "dry run" });
    console.log(`Read-only board server sic_post_task -> dryRun=${String(dry.dryRun)} (no transaction sent)`);

    // ---------------- Scenario A ----------------
    console.log("\n=== Scenario A: valid delivery, poster verifies manifest, then accepts ===");
    const startA = await balances(reader, who);
    printBalances("Balances before", startA);

    const spec = "Deliver report.md and data.json describing the SIC fee split, with a sic-evidence-manifest/v1 manifest as the result.";
    const postedA = await poster.call<{ taskId: string; tx: string; feeUsdc: string; workerNetUsdc: string }>("sic_post_task", {
      amountUsdc: TASK_USDC,
      inSeconds: "86400",
      spec,
    });
    const taskA = postedA.taskId;
    console.log(`\n1. poster  sic_post_task      task ${taskA}, ${TASK_USDC} ${SYMBOL} locked, quote fee ${postedA.feeUsdc}, worker net ${postedA.workerNetUsdc}`);
    console.log(`   tx ${postedA.tx}`);
    printBalances("Balances after post", await balances(reader, who), startA);

    const listed = await board.call<{ id: string; status: string; amountUsdc: string }[]>("sic_list_tasks");
    console.log(`\n2. board   sic_list_tasks     ${listed.map((t) => `#${t.id} ${t.status} ${t.amountUsdc}`).join("; ")}`);
    const readA = await board.call<{ status?: string; statusName?: string; specHash: string }>("sic_read_task", { taskId: taskA });
    console.log(`   board   sic_read_task      #${taskA} ${readA.statusName ?? readA.status}, specHash ${readA.specHash}`);

    const claimed = await worker.call<{ tx: string; status: string }>("sic_claim", { taskId: taskA });
    console.log(`\n3. worker  sic_claim          task ${taskA} -> ${claimed.status}`);
    console.log(`   tx ${claimed.tx}`);

    const bindingA: TaskBinding = { chainId, escrow, taskId: taskA, specHash: readA.specHash };
    const dirA = path.join(ROOT, "out", `task-${taskA}`);
    const filesA = writeDelivery(dirA, taskA, "Scenario A: delivered unchanged.");
    const manifestA = manifestText(buildManifest(bindingA, dirA, filesA));
    writeFileSync(path.join(dirA, "manifest.json"), manifestA);
    console.log(`\n4. worker  builds manifest    ${filesA.length} files, manifest sha256 ${sha256Hex(manifestA)}`);
    const submittedA = await worker.call<{ tx: string; status: string }>("sic_submit", { taskId: taskA, result: manifestA });
    console.log(`   worker  sic_submit         task ${taskA} -> ${submittedA.status} (result = manifest text)`);
    console.log(`   tx ${submittedA.tx}`);

    const onChainA = await poster.call<{ resultHash: string }>("sic_read_task", { taskId: taskA });
    console.log(`\n5. poster  verifies delivery  on-chain resultHash ${onChainA.resultHash}`);
    const checkA = verifyDelivery({ manifestText: manifestA, onChainResultHash: onChainA.resultHash, binding: bindingA, dir: dirA });
    printChecks(checkA);
    if (!checkA.ok) throw new Error("Scenario A verification failed unexpectedly.");
    const beforeAccept = await balances(reader, who);
    const accepted = await poster.call<{ tx: string; status: string }>("sic_accept", { taskId: taskA });
    console.log(`\n6. poster  sic_accept         task ${taskA} -> ${accepted.status} (manifest verified)`);
    console.log(`   tx ${accepted.tx}`);
    const endA = await balances(reader, who);
    printBalances("Balances after accept (delta vs. before post)", endA, startA);

    const expectFee = 25_000n; // 0.50% of 5 USDC
    const expectNet = 5_000_000n - expectFee;
    const deltasOk =
      startA.Poster - endA.Poster === 5_000_000n &&
      endA.Worker - startA.Worker === expectNet &&
      endA.Treasury - startA.Treasury === expectFee &&
      endA.Escrow === startA.Escrow &&
      beforeAccept.Escrow - endA.Escrow === 5_000_000n;
    console.log(`   check: poster -5.000000, worker +4.975000, treasury +0.025000, escrow back to start: ${deltasOk ? "ok" : "FAIL"}`);
    if (!deltasOk) failed = true;

    // ---------------- Scenario B ----------------
    console.log("\n=== Scenario B: tampered delivery, poster refuses to accept and disputes ===");
    const startB = await balances(reader, who);
    const postedB = await poster.call<{ taskId: string; tx: string; wouldCall: string }>("sic_post_task", {
      amountUsdc: TASK_USDC,
      inSeconds: "86400",
      spec: `${spec} (assigned hire)`,
      worker: who.Worker,
    });
    const taskB = postedB.taskId;
    console.log(`1. poster  sic_post_task      task ${taskB} via ${postedB.wouldCall} to the worker (assignment accepted on post)`);
    console.log(`   tx ${postedB.tx}`);
    const readB = await board.call<{ statusName?: string; status?: string; specHash: string; worker: string }>("sic_read_task", { taskId: taskB });
    console.log(`   board   sic_read_task      #${taskB} ${readB.statusName ?? readB.status}, worker ${readB.worker}`);

    const bindingB: TaskBinding = { chainId, escrow, taskId: taskB, specHash: readB.specHash };
    const dirB = path.join(ROOT, "out", `task-${taskB}`);
    const filesB = writeDelivery(dirB, taskB, "Scenario B: this line is altered after submission.");
    const manifestB = manifestText(buildManifest(bindingB, dirB, filesB));
    writeFileSync(path.join(dirB, "manifest.json"), manifestB);
    const submittedB = await worker.call<{ tx: string; status: string }>("sic_submit", { taskId: taskB, result: manifestB });
    console.log(`2. worker  sic_submit         task ${taskB} -> ${submittedB.status}, manifest sha256 ${sha256Hex(manifestB)}`);
    console.log(`   tx ${submittedB.tx}`);

    const tampered = readFileSync(path.join(dirB, "report.md"), "utf8").replace("altered after submission", "ALTERED AFTER SUBMISSION");
    writeFileSync(path.join(dirB, "report.md"), tampered);
    console.log("3. (tamper) report.md is changed after the manifest was submitted on-chain");

    const onChainB = await poster.call<{ resultHash: string }>("sic_read_task", { taskId: taskB });
    console.log(`4. poster  verifies delivery  on-chain resultHash ${onChainB.resultHash}`);
    const checkB = verifyDelivery({ manifestText: manifestB, onChainResultHash: onChainB.resultHash, binding: bindingB, dir: dirB });
    printChecks(checkB);
    if (checkB.ok) {
      failed = true;
      console.log("   FAIL: tampered delivery passed verification");
    } else {
      console.log(`5. poster  refuses sic_accept  task ${taskB} (manifest mismatch)`);
      const mismatch = checkB.checks.filter((c) => !c.ok).map((c) => c.name).join("; ");
      const disputed = await poster.call<{ tx: string; status: string }>("sic_dispute", {
        taskId: taskB,
        reason: `sic-evidence-manifest/v1 mismatch: ${mismatch}`,
      });
      console.log(`   poster  sic_dispute        task ${taskB} -> ${disputed.status} (so the task cannot be finalized after the review window)`);
      console.log(`   tx ${disputed.tx}`);
    }
    const endB = await balances(reader, who);
    printBalances("Balances after scenario B (delta vs. before post)", endB, startB);
    const heldOk = endB.Escrow - startB.Escrow === 5_000_000n && endB.Worker === startB.Worker;
    console.log(`   check: 5.000000 still held in escrow, worker unpaid: ${heldOk ? "ok" : "FAIL"}`);
    if (!heldOk) failed = true;

    const finalList = await board.call<{ id: string; status: string }[]>("sic_list_tasks");
    console.log(`\nFinal board: ${finalList.map((t) => `#${t.id} ${t.status}`).join("; ")}`);
    console.log(failed ? "\nDEMO FAILED" : "\nDEMO PASSED");
  } finally {
    await Promise.all([board.close(), poster.close(), worker.close()]);
  }
  if (failed) process.exitCode = 1;
}

await main();
