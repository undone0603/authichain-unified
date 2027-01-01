import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { generateSbom } from "./generate-sbom-2026.mjs";

test("generates CycloneDX 1.6 SBOM with 2026 minimum elements from fixture manifests", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sbom-2026-test-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({
        name: "fixture-app",
        version: "1.2.3",
        license: "MIT",
        dependencies: { "@noble/curves": "^2.0.0", zod: "3.24.0" },
        devDependencies: { vitest: "^5.0.0" },
      })
    );
    fs.writeFileSync(
      path.join(tmp, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n"
    );
    fs.writeFileSync(
      path.join(tmp, "pyproject.toml"),
      [
        "[project]",
        'name = "agentz-fixture"',
        'version = "0.1.0"',
        "dependencies = [",
        '  "httpx>=0.28.0",',
        '  "pydantic[email]>=2.0",',
        "]",
        "",
        "[project.optional-dependencies]",
        'dev = ["pytest>=9.0"]',
      ].join("\n")
    );

    const { sbom, summary } = generateSbom({
      repoDir: tmp,
      timestamp: "2026-12-28T00:00:00.000Z",
    });

    assert.equal(sbom.bomFormat, "CycloneDX");
    assert.equal(sbom.specVersion, "1.6");
    assert.match(sbom.serialNumber, /^urn:uuid:/);
    assert.equal(sbom.metadata.timestamp, "2026-12-28T00:00:00.000Z");
    assert.equal(
      sbom.metadata.tools.components[0].name,
      "authichain-sbom-2026-generator"
    );
    assert.equal(
      sbom.metadata.authors[0].name,
      "Zachary Kietzman — AuthiChain"
    );
    assert.equal(sbom.metadata.lifecycles[0].phase, "build");
    assert.equal(sbom.metadata.component.hashes[0].alg, "SHA-256");
    assert.match(sbom.metadata.component.hashes[0].content, /^[0-9a-f]{64}$/);
    assert.equal(summary.npmCount, 3);
    assert.equal(summary.pyCount, 3);
    assert.equal(summary.totalComponents, 6);
    assert.equal(sbom.dependencies[0].dependsOn.length, 6);

    const propMap = Object.fromEntries(
      sbom.metadata.properties.map(p => [p.name, p.value])
    );
    assert.equal(
      propMap["sbom:author_signature"],
      "unsigned_pending_external_key"
    );
    assert.equal(propMap["sbom:complete_transitive_visibility"], "false");
    assert.equal(sbom.signature, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parses transitive pnpm-lock.yaml packages with SHA-512 hex digests and requirements-agentz.txt", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sbom-2026-trans-"));
  try {
    const sampleDigestB64 = Buffer.alloc(64, 0xab).toString("base64");
    fs.writeFileSync(
      path.join(tmp, "pnpm-lock.yaml"),
      [
        "lockfileVersion: '9.0'",
        "packages:",
        "",
        "  '@scope/pkg@1.2.3':",
        `    resolution: {integrity: sha512-${sampleDigestB64}}`,
        "",
        "  cross-spawn@7.1.2:",
        `    resolution: {integrity: sha512-${sampleDigestB64}}`,
        "",
        "snapshots:",
        "  cross-spawn@7.1.2: {}",
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(tmp, "requirements-agentz.txt"),
      ["# pinned", "anyio==4.14.2", "cryptography==48.0.1"].join("\n")
    );

    const { sbom, summary } = generateSbom({
      repoDir: tmp,
      timestamp: "2026-12-28T00:00:00.000Z",
    });
    assert.equal(summary.npmTransitiveCount, 2);
    assert.equal(summary.pyPinnedCount, 2);
    assert.equal(summary.totalComponents, 4);
    const propMap = Object.fromEntries(
      sbom.metadata.properties.map(p => [p.name, p.value])
    );
    assert.equal(propMap["sbom:complete_transitive_visibility"], "true");
    const scoped = sbom.components.find(c => c.name === "@scope/pkg");
    assert.equal(scoped.version, "1.2.3");
    assert.equal(scoped.hashes[0].alg, "SHA-512");
    assert.equal(scoped.hashes[0].content, "ab".repeat(64));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scans real repository manifests without leaking secrets", () => {
  const repoRoot = path.resolve(
    path.dirname(
      new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")
    ),
    "../.."
  );
  const { sbom, summary } = generateSbom({ repoDir: repoRoot });

  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(sbom.specVersion, "1.6");
  assert.ok(summary.npmCount > 0, "expected direct npm dependencies");
  assert.ok(
    summary.npmTransitiveCount > 500,
    "expected >500 transitive npm packages from pnpm-lock.yaml"
  );
  assert.ok(
    summary.pyPinnedCount > 100,
    "expected >100 pinned Python packages from requirements-agentz.txt"
  );
  assert.ok(summary.totalComponents === sbom.components.length);
  const propMap = Object.fromEntries(
    sbom.metadata.properties.map(p => [p.name, p.value])
  );
  assert.equal(propMap["sbom:complete_transitive_visibility"], "true");
  assert.equal(
    propMap["sbom:author_signature"],
    "unsigned_pending_external_key"
  );
  const serialized = JSON.stringify(sbom);
  assert.doesNotMatch(serialized, /PRIVATE_KEY|SERVICE_ROLE_KEY|ghp_|sk_live_/);
});
