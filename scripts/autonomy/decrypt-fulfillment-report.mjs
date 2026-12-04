#!/usr/bin/env node
// Decrypt an Actions artifact locally. Never run on a shared or logged host.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { decryptPrivateReport } from "./fulfillment-private-report.mjs";

const [input, output] = process.argv.slice(2);
const key = process.env.STRIPE_READ_KEY;
if (!input || !output || !key) {
  console.error("Usage: STRIPE_READ_KEY=<protected read key> node scripts/autonomy/decrypt-fulfillment-report.mjs <artifact.json> <private-output.json>");
  process.exit(2);
}
const report = decryptPrivateReport(await readFile(resolve(input), "utf8"), key);
await writeFile(resolve(output), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
console.log("Decrypted private fulfillment report written with mode 0600.");
