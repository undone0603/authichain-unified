import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildManifest, canonicalJson, manifestText, onChainResultHash, verifyDelivery, type TaskBinding } from "../src/manifest.ts";

const binding: TaskBinding = {
  chainId: 31337,
  escrow: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
  taskId: "1",
  specHash: "0x344df8b9abc7af41d32af2988490e2da23039652c914f120616468e952d89d8d",
};

function delivery(): { dir: string; text: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "sic-evidence-"));
  writeFileSync(path.join(dir, "report.md"), "hello SIC\n");
  writeFileSync(path.join(dir, "data.json"), '{"a":1}\n');
  return { dir, text: manifestText(buildManifest(binding, dir, ["report.md", "data.json"])) };
}

test("canonical JSON sorts keys and is stable", () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
});

test("valid delivery verifies against the on-chain hash", () => {
  const { dir, text } = delivery();
  const result = verifyDelivery({ manifestText: text, onChainResultHash: onChainResultHash(text), binding, dir });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});

test("tampered result file -> sha256 mismatch -> poster must not accept", () => {
  const { dir, text } = delivery();
  writeFileSync(path.join(dir, "report.md"), "hello SIC, edited\n");
  const result = verifyDelivery({ manifestText: text, onChainResultHash: onChainResultHash(text), binding, dir });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some((c) => c.name === "file report.md sha256" && !c.ok));
});

test("manifest text differing from what was submitted on-chain is rejected", () => {
  const { dir, text } = delivery();
  const submittedHash = onChainResultHash(text);
  const swapped = text.replace('"taskId":"1"', '"taskId":"1" ');
  const result = verifyDelivery({ manifestText: swapped, onChainResultHash: submittedHash, binding, dir });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some((c) => c.name.startsWith("manifest keccak256") && !c.ok));
});

test("manifest bound to another task is rejected", () => {
  const { dir, text } = delivery();
  const result = verifyDelivery({
    manifestText: text,
    onChainResultHash: onChainResultHash(text),
    binding: { ...binding, taskId: "2" },
    dir,
  });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some((c) => c.name === "manifest is bound to this task" && !c.ok));
});

test("missing delivered file is rejected", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sic-evidence-"));
  writeFileSync(path.join(dir, "report.md"), "x");
  const text = manifestText(buildManifest(binding, dir, ["report.md"]));
  const empty = mkdtempSync(path.join(tmpdir(), "sic-evidence-empty-"));
  const result = verifyDelivery({ manifestText: text, onChainResultHash: onChainResultHash(text), binding, dir: empty });
  assert.equal(result.ok, false);
});

test("manifest paths cannot escape the delivery folder", () => {
  const { dir } = delivery();
  assert.throws(() => buildManifest(binding, dir, ["../etc/passwd"]), /escapes/);
});
