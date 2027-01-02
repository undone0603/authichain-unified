import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

const templateRoot = path.resolve(import.meta.dirname);

const NODE_TEST_IMPORT = /(?:from\s+|require\(\s*)[`"']node:test[`"']/;
const TEST_FILE = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  "coverage",
  ".turbo",
  ".next",
]);

// Setting `test.exclude` replaces Vitest's defaults, so they are spread back
// in below. node:test files stay with their workspace runners.
function nodeTestFiles(root: string): string[] {
  const found: string[] = [];
  const scan = [
    "api",
    "apps",
    "client",
    "packages",
    "protocol",
    "scripts",
    "server",
    "shared",
    "src",
    "worker-app",
    "workers",
  ];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!TEST_FILE.test(ent.name)) continue;
      let text = "";
      try {
        text = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      if (!NODE_TEST_IMPORT.test(text)) continue;
      found.push(path.relative(root, abs).split(path.sep).join("/"));
    }
  };
  for (const rel of scan) walk(path.join(root, rel));
  return found;
}

export default defineConfig({
  root: templateRoot,
  plugins: [react()],
  // Prefix-only Node 22 builtin: Vite import-analysis must not bundle it
  // under the default jsdom environment.
  ssr: {
    external: ["node:sqlite"],
  },
  resolve: {
    alias: [
      // Server-side carve-outs must come before the client catch-all.
      // Using regex to avoid prefix-matching scoped packages like @trpc and
      // @radix.
      //
      // Each replacement must end in $1, because a regex `find` is applied as
      // id.replace(find, replacement) and these patterns are anchored with $ —
      // so the match spans the whole specifier, subpath included. Without the
      // backreference the subpath is swallowed: "@/db/schema" becomes "src/db"
      // and "@/lib/attestation/v01" becomes a directory with no index file.
      // A non-participating group substitutes as empty, so bare "@/db" still
      // resolves to src/db.
      {
        find: /^@\/lib\/attestation(\/.*)?$/,
        replacement:
          path.resolve(templateRoot, "src", "lib", "attestation") + "$1",
      },
      {
        find: /^@\/lib\/compliance(\/.*)?$/,
        replacement:
          path.resolve(templateRoot, "src", "lib", "compliance") + "$1",
      },
      // Same carve-out as attestation above: these live under src/lib, while
      // the catch-all sends @/* to client/src. A blanket @/lib rule cannot be
      // used — client/src/lib/utils.ts is imported as @/lib/utils by most of
      // the UI components.
      {
        find: /^@\/lib\/fingerprint(\/.*)?$/,
        replacement:
          path.resolve(templateRoot, "src", "lib", "fingerprint") + "$1",
      },
      {
        find: /^@\/lib\/genetics(\/.*)?$/,
        replacement:
          path.resolve(templateRoot, "src", "lib", "genetics") + "$1",
      },
      // Next webhook route deps (src/app/api/stripe/webhook/route.ts), plus
      // founder-alerts (src/lib/dreamdash/notify-draft.ts). None of these
      // basenames exist under client/src/lib, so no client test can be
      // importing them through the catch-all today; the carve-out only fixes
      // resolution for src/ consumers.
      {
        find: /^@\/lib\/(provisioning|billing-emails|brand-billing|email|dpp-loop|dpp-payment-eligibility|dpp-verify|dpp-fulfill-checkout|ledger-service|growth|supabase-admin|stripe-construct-event|founder-alerts|anchoring-status|blockchain|automation|vertical-verification|api-usage|rate-limit|x402|seal-attestation|dreamdash)(\/.*)?$/,
        replacement: path.resolve(templateRoot, "src", "lib") + "/$1$2",
      },
      // src/utils (Supabase server/client helpers). client/src has no utils/
      // directory, so the catch-all never served these.
      {
        find: /^@\/utils(\/.*)?$/,
        replacement: path.resolve(templateRoot, "src", "utils") + "$1",
      },
      {
        find: /^@\/db(\/.*)?$/,
        replacement: path.resolve(templateRoot, "src", "db") + "$1",
      },
      {
        find: "@/../fixtures",
        replacement: path.resolve(templateRoot, "fixtures"),
      },
      // Client catch-all: @/anything-else → client/src
      {
        find: /^@\/(.*)/,
        replacement: path.resolve(templateRoot, "client", "src", "$1"),
      },
      { find: "@shared", replacement: path.resolve(templateRoot, "shared") },
      {
        find: "@assets",
        replacement: path.resolve(templateRoot, "attached_assets"),
      },
      {
        find: "@authichain/verifier",
        replacement: path.resolve(
          templateRoot,
          "packages",
          "verifier",
          "src",
          "index.ts"
        ),
      },
      {
        find: "@authichain/evidence",
        replacement: path.resolve(
          templateRoot,
          "packages",
          "evidence",
          "src",
          "index.ts"
        ),
      },
      {
        find: "@authichain/policy",
        replacement: path.resolve(
          templateRoot,
          "packages",
          "policy",
          "src",
          "index.ts"
        ),
      },
      {
        find: "@authichain/verification-runner",
        replacement: path.resolve(
          templateRoot,
          "packages",
          "verification-runner",
          "src",
          "index.ts"
        ),
      },
    ],
  },
  test: {
    globals: true,
    environment: "jsdom",
    testTimeout: 30000,
    hookTimeout: 60000,
    setupFiles: [
      "./scripts/vitest-isolate-delivery-env.ts",
      "./apps/verifier-web/src/setupTests.ts",
    ],
    server: {
      deps: {
        external: [/^node:sqlite$/],
      },
    },
    exclude: [
      ...configDefaults.exclude,
      "apps/agent-browser/**",
      ...nodeTestFiles(templateRoot),
    ],
    include: [
      "api/**/*.test.ts",
      "server/**/*.test.ts",
      "server/**/*.spec.ts",
      "shared/**/*.test.ts",
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "src/**/*.spec.ts",
      "worker-app/**/*.test.ts",
      "worker/**/*.test.ts",
      "scripts/**/*.test.ts",
      "client/**/*.test.ts",
      "client/**/*.test.tsx",
      "workers/**/*.test.ts",
      "protocol/**/*.test.mjs",
      "protocol/**/*.test.ts",
      "ops/**/*.test.ts",
      "scripts/**/*.test.js",
      "packages/**/*.test.ts",
      "apps/**/*.test.ts",
      "apps/**/*.test.tsx",
    ],
  },
});
