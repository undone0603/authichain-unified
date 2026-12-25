#!/usr/bin/env node
// Decrypt an Actions artifact. Run only on a private local host; never in CI logs or shared output.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { decryptPrivateReport } from "./fulfillment-private-report.mjs";

export async function writePrivateReportFile(outputPath, report) {
  // Exclusive create: never truncate an existing path whose mode may be broader than 0600.
  await writeFile(resolve(outputPath), JSON.stringify(report, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}

async function main() {
  const [input, output] = process.argv.slice(2);
  const key = process.env.STRIPE_FULFILLMENT_READ_KEY;
  if (!input || !output || !key) {
    console.error("Usage: STRIPE_FULFILLMENT_READ_KEY=<restricted live key> node scripts/autonomy/decrypt-fulfillment-report.mjs <artifact.json> <new-private-output.json>");
    process.exitCode = 2;
    return;
  }
  const report = decryptPrivateReport(await readFile(resolve(input), "utf8"), key);
  await writePrivateReportFile(output, report);
  console.log("Decrypted private fulfillment report written to a new file with mode 0600.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error?.code === "EEXIST"
      ? "Refusing to overwrite an existing plaintext output; choose a new path."
      : "Private report decryption failed; no existing output was overwritten.");
    process.exitCode = 1;
  });
}
