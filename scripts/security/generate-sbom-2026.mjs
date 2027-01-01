#!/usr/bin/env node
/**
 * generate-sbom-2026.mjs
 * ----------------------
 * Zero-dependency CycloneDX 1.6 SBOM generator aligned with the
 * 2026 NSA/CISA Minimum Elements for a Software Bill of Materials.
 *
 * Usage:
 *   node scripts/security/generate-sbom-2026.mjs --repo <dir> --out <file>
 *
 * Honest disclosure:
 *   - Inventories direct declared npm (package.json), transitive npm packages
 *     from pnpm-lock.yaml (with SHA-512/SHA-256 integrity digests), direct
 *     Python (pyproject.toml), and pinned runtime Python (requirements-agentz.txt).
 *   - Does NOT apply author signatures; author signature must be applied
 *     externally with a production key.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOL_NAME = "authichain-sbom-2026-generator";
const TOOL_VERSION = "1.1.0";

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function parsePyDep(raw) {
  const cleaned = String(raw || "").trim();
  if (!cleaned) return null;
  const m = /^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?\s*(.*)$/.exec(cleaned);
  if (!m) return null;
  const name = m[1];
  const spec = (m[2] || "").replace(/;.*$/, "").trim();
  return { name, version: spec || "unspecified" };
}

function stripQuoted(text) {
  return String(text || "").replace(/["'][^"']*["']/g, "");
}

function parsePyprojectToml(content) {
  const project = { name: "agentz", version: "0.0.0" };
  const deps = [];
  const devDeps = [];
  let section = "";
  let inArrayKey = "";

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;

    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.slice(1, -1).trim();
      inArrayKey = "";
      continue;
    }

    if (section === "project" && !inArrayKey) {
      const kv = /^(name|version)\s*=\s*["']([^"']+)["']/.exec(line);
      if (kv) {
        project[kv[1]] = kv[2];
        continue;
      }
      if (/^dependencies\s*=\s*\[/.test(line)) {
        const inline = line.slice(line.indexOf("[") + 1);
        const closes = stripQuoted(inline).includes("]");
        const slice = closes
          ? inline.slice(0, inline.lastIndexOf("]"))
          : inline;
        for (const m of slice.matchAll(/["']([^"']+)["']/g)) {
          const p = parsePyDep(m[1]);
          if (p) deps.push(p);
        }
        inArrayKey = closes ? "" : "dependencies";
        continue;
      }
    }

    if (section === "project" && inArrayKey === "dependencies") {
      const closes = stripQuoted(line).includes("]");
      const slice = closes ? line.slice(0, line.lastIndexOf("]")) : line;
      for (const m of slice.matchAll(/["']([^"']+)["']/g)) {
        const p = parsePyDep(m[1]);
        if (p) deps.push(p);
      }
      if (closes) inArrayKey = "";
      continue;
    }

    if (section.startsWith("project.optional-dependencies")) {
      if (/^[A-Za-z0-9._-]+\s*=\s*\[/.test(line)) {
        const inline = line.slice(line.indexOf("[") + 1);
        const closes = stripQuoted(inline).includes("]");
        const slice = closes
          ? inline.slice(0, inline.lastIndexOf("]"))
          : inline;
        for (const m of slice.matchAll(/["']([^"']+)["']/g)) {
          const p = parsePyDep(m[1]);
          if (p) devDeps.push(p);
        }
        inArrayKey = closes ? "" : "optional";
      } else if (inArrayKey === "optional") {
        const closes = stripQuoted(line).includes("]");
        const slice = closes ? line.slice(0, line.lastIndexOf("]")) : line;
        for (const m of slice.matchAll(/["']([^"']+)["']/g)) {
          const p = parsePyDep(m[1]);
          if (p) devDeps.push(p);
        }
        if (closes) inArrayKey = "";
      }
    }
  }

  return { project, deps, devDeps };
}

function npmPurl(name, version) {
  const cleanVer =
    String(version || "unspecified").replace(/^[\^~>=<* ]+/, "") ||
    "unspecified";
  if (name.startsWith("@")) {
    const [scope, pkg] = name.split("/");
    return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}@${encodeURIComponent(cleanVer)}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(cleanVer)}`;
}

function pypiPurl(name, version) {
  const norm = name.toLowerCase().replace(/[-_.]+/g, "-");
  const cleanVer =
    String(version || "unspecified").replace(/^[\^~>=<!= ]+/, "") ||
    "unspecified";
  return `pkg:pypi/${encodeURIComponent(norm)}@${encodeURIComponent(cleanVer)}`;
}

export function parsePnpmLockPackages(content) {
  const results = [];
  let inPackages = false;
  let current = null;

  for (const rawLine of String(content || "").split(/\r?\n/)) {
    if (/^packages:\s*$/.test(rawLine)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    if (/^[A-Za-z0-9_-]+:/.test(rawLine)) {
      // Next top-level YAML section (e.g., snapshots:)
      break;
    }
    const headerMatch = /^ {2}(?:'([^']+)'|"([^"]+)"|([^'\s][^:]*)):\s*$/.exec(
      rawLine
    );
    if (headerMatch) {
      if (current) results.push(current);
      const spec = headerMatch[1] || headerMatch[2] || headerMatch[3] || "";
      const atIdx = spec.lastIndexOf("@");
      if (atIdx <= 0) {
        current = null;
        continue;
      }
      const name = spec.slice(0, atIdx);
      const version = spec.slice(atIdx + 1);
      if (version.startsWith("file:")) {
        current = null;
        continue;
      }
      current = { name, version, hashes: [] };
      continue;
    }
    if (current && rawLine.includes("integrity:")) {
      const intMatch = /integrity:\s*(sha512|sha256)-([A-Za-z0-9+/=]+)/.exec(
        rawLine
      );
      if (intMatch) {
        const alg = intMatch[1] === "sha512" ? "SHA-512" : "SHA-256";
        const hex = Buffer.from(intMatch[2], "base64").toString("hex");
        current.hashes.push({ alg, content: hex });
      }
    }
  }
  if (current) results.push(current);
  return results;
}

export function parseRequirementsTxt(content) {
  const pinned = [];
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = /^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?==([^\s;]+)/.exec(line);
    if (m) pinned.push({ name: m[1], version: m[2] });
  }
  return pinned;
}

export function generateSbom({
  repoDir,
  timestamp = new Date().toISOString(),
}) {
  const rootPath = path.resolve(repoDir);
  const pkgPath = path.join(rootPath, "package.json");
  const lockPath = path.join(rootPath, "pnpm-lock.yaml");
  const pyPath = path.join(rootPath, "pyproject.toml");
  const reqPath = path.join(rootPath, "requirements-agentz.txt");

  const manifestHashes = [];
  const components = [];
  const seenRefs = new Set();

  let rootName = "authichain-unified";
  let rootVersion = "0.0.0";
  let rootLicense = null;

  let npmCount = 0;
  let npmTransitiveCount = 0;
  let pyCount = 0;
  let pyPinnedCount = 0;

  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    rootName = pkg.name || rootName;
    rootVersion = pkg.version || rootVersion;
    rootLicense = pkg.license || null;
    manifestHashes.push({ alg: "SHA-256", content: sha256File(pkgPath) });

    for (const [name, version] of Object.entries(pkg.dependencies || {})) {
      const ref = `npm:${name}@${version}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      components.push({
        "bom-ref": ref,
        type: "library",
        name,
        version: String(version),
        scope: "required",
        purl: npmPurl(name, version),
        properties: [
          { name: "authichain:rail", value: "AuthiChain" },
          { name: "authichain:source_manifest", value: "package.json" },
          { name: "sbom:dependency_type", value: "direct" },
        ],
      });
      npmCount += 1;
    }

    for (const [name, version] of Object.entries(pkg.devDependencies || {})) {
      const ref = `npm:${name}@${version}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      components.push({
        "bom-ref": ref,
        type: "library",
        name,
        version: String(version),
        scope: "optional",
        purl: npmPurl(name, version),
        properties: [
          { name: "authichain:rail", value: "AuthiChain" },
          { name: "authichain:source_manifest", value: "package.json" },
          { name: "sbom:dependency_type", value: "direct-dev" },
        ],
      });
      npmCount += 1;
    }
  }

  let lockfileSha256 = null;
  if (fs.existsSync(lockPath)) {
    const lockText = fs.readFileSync(lockPath, "utf8");
    lockfileSha256 = sha256File(lockPath);
    for (const pkg of parsePnpmLockPackages(lockText)) {
      const ref = `npm-lock:${pkg.name}@${pkg.version}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      components.push({
        "bom-ref": ref,
        type: "library",
        name: pkg.name,
        version: pkg.version,
        scope: "required",
        purl: npmPurl(pkg.name, pkg.version),
        ...(pkg.hashes.length > 0 ? { hashes: pkg.hashes } : {}),
        properties: [
          { name: "authichain:rail", value: "AuthiChain" },
          { name: "authichain:source_manifest", value: "pnpm-lock.yaml" },
          { name: "sbom:dependency_type", value: "transitive" },
        ],
      });
      npmTransitiveCount += 1;
    }
  }

  let pyManifestSha256 = null;
  if (fs.existsSync(pyPath)) {
    const pyText = fs.readFileSync(pyPath, "utf8");
    pyManifestSha256 = sha256File(pyPath);
    const { deps, devDeps } = parsePyprojectToml(pyText);

    for (const d of deps) {
      const ref = `pypi:${d.name}@${d.version}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      components.push({
        "bom-ref": ref,
        type: "library",
        name: d.name,
        version: d.version,
        scope: "required",
        purl: pypiPurl(d.name, d.version),
        properties: [
          { name: "authichain:rail", value: "AgentZ" },
          { name: "authichain:source_manifest", value: "pyproject.toml" },
          { name: "sbom:dependency_type", value: "direct" },
        ],
      });
      pyCount += 1;
    }

    for (const d of devDeps) {
      const ref = `pypi:${d.name}@${d.version}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      components.push({
        "bom-ref": ref,
        type: "library",
        name: d.name,
        version: d.version,
        scope: "optional",
        purl: pypiPurl(d.name, d.version),
        properties: [
          { name: "authichain:rail", value: "AgentZ" },
          { name: "authichain:source_manifest", value: "pyproject.toml" },
          { name: "sbom:dependency_type", value: "direct-optional" },
        ],
      });
      pyCount += 1;
    }
  }

  let reqManifestSha256 = null;
  if (fs.existsSync(reqPath)) {
    const reqText = fs.readFileSync(reqPath, "utf8");
    reqManifestSha256 = sha256File(reqPath);
    for (const d of parseRequirementsTxt(reqText)) {
      const ref = `pypi-pin:${d.name}@${d.version}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);
      components.push({
        "bom-ref": ref,
        type: "library",
        name: d.name,
        version: d.version,
        scope: "required",
        purl: pypiPurl(d.name, d.version),
        properties: [
          { name: "authichain:rail", value: "AgentZ" },
          {
            name: "authichain:source_manifest",
            value: "requirements-agentz.txt",
          },
          { name: "sbom:dependency_type", value: "pinned-runtime" },
        ],
      });
      pyPinnedCount += 1;
    }
  }

  const hasTransitive = npmTransitiveCount > 0;
  const rootRef = `root:${rootName}@${rootVersion}`;
  const rootComponent = {
    "bom-ref": rootRef,
    type: "application",
    name: rootName,
    version: rootVersion,
    hashes: manifestHashes,
    ...(rootLicense ? { licenses: [{ license: { id: rootLicense } }] } : {}),
    properties: [
      {
        name: "sbom:coverage",
        value: hasTransitive
          ? "direct_plus_transitive_pnpm_lock_and_pinned_requirements"
          : "direct_declared_manifests_only_transitive_lockfile_hashed",
      },
      { name: "sbom:author_signature", value: "unsigned_pending_external_key" },
      {
        name: "sbom:generation_context",
        value: "offline_source_manifest_scan",
      },
      ...(lockfileSha256
        ? [{ name: "authichain:pnpm_lock_sha256", value: lockfileSha256 }]
        : []),
      ...(pyManifestSha256
        ? [
            {
              name: "authichain:pyproject_toml_sha256",
              value: pyManifestSha256,
            },
          ]
        : []),
      ...(reqManifestSha256
        ? [
            {
              name: "authichain:requirements_agentz_sha256",
              value: reqManifestSha256,
            },
          ]
        : []),
    ],
  };

  const sbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp,
      lifecycles: [{ phase: "build" }],
      tools: {
        components: [
          {
            type: "application",
            name: TOOL_NAME,
            version: TOOL_VERSION,
          },
        ],
      },
      authors: [{ name: "Zachary Kietzman — AuthiChain" }],
      component: rootComponent,
      properties: [
        {
          name: "sbom:standard_baseline",
          value: "NSA/CISA 2026 Minimum Elements for SBOM (advisory)",
        },
        {
          name: "sbom:author_signature",
          value: "unsigned_pending_external_key",
        },
        { name: "sbom:npm_direct_count", value: String(npmCount) },
        {
          name: "sbom:npm_transitive_count",
          value: String(npmTransitiveCount),
        },
        { name: "sbom:python_direct_count", value: String(pyCount) },
        { name: "sbom:python_pinned_count", value: String(pyPinnedCount) },
        {
          name: "sbom:complete_transitive_visibility",
          value: hasTransitive ? "true" : "false",
        },
      ],
    },
    components,
    dependencies: [
      {
        ref: rootRef,
        dependsOn: components.map(c => c["bom-ref"]),
      },
    ],
  };

  return {
    sbom,
    summary: {
      npmCount,
      npmTransitiveCount,
      pyCount,
      pyPinnedCount,
      totalComponents: components.length,
    },
  };
}

function parseCliArgs(argv) {
  const out = { repo: process.cwd(), outFile: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--repo" && argv[i + 1]) {
      out.repo = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--out" && argv[i + 1]) {
      out.outFile = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { repo, outFile } = parseCliArgs(process.argv.slice(2));
  const { sbom, summary } = generateSbom({ repoDir: repo });
  const json = JSON.stringify(sbom, null, 2) + "\n";
  const digest = crypto.createHash("sha256").update(json).digest("hex");
  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    fs.writeFileSync(outFile, json, "utf8");
  } else {
    process.stdout.write(json);
  }
  process.stderr.write(
    `SBOM generated: CycloneDX 1.6 | npm_direct=${summary.npmCount} | npm_transitive=${summary.npmTransitiveCount} | python_direct=${summary.pyCount} | python_pinned=${summary.pyPinnedCount} | total=${summary.totalComponents} | sha256=${digest}\n`
  );
}
