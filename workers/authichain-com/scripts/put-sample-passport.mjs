#!/usr/bin/env node
/**
 * Operator helper for the private sample-passport route (GET /x/<token>).
 *
 *   node workers/authichain-com/scripts/put-sample-passport.mjs <page.html>
 *
 * It validates the page, generates a fresh token and PRINTS the wrangler
 * command and the resulting URL. It never runs the put, never calls the
 * network and never writes a file: a human reads the output and runs the
 * command. The token is the only access control, so treat the URL as a secret.
 *
 * Rules the page must meet (the Worker re-checks the first two and fails
 * closed with a 404 if either is missing):
 *   1. the exact robots meta tag
 *   2. the exact removal footer sentence
 *   3. no <script> tag
 *   4. no <meta http-equiv="refresh"> and no <base> tag
 *   5. no external resource: no http(s):// or protocol-relative src/href/data/
 *      srcset/poster on link, img, iframe, object, embed, source, video,
 *      audio or input tags, and no external url() or @import in CSS
 * Any page that names a third party needs Zac's go before it is put.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const ROBOTS_META =
  '<meta name="robots" content="noindex, nofollow, noarchive">';
export const REMOVAL_FOOTER =
  "Want this removed? Reply 'remove' and we delete it within 2 business days.";
export const TTL_SECONDS = 2592000; // 30 days
export const BINDING = "SAMPLE_PASSPORT_KV";
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;

/** base64url (no padding) of 16 bytes from crypto.getRandomValues = 22 chars, 128 bits. */
export function generateToken(cryptoImpl = globalThis.crypto) {
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const RESOURCE_TAGS =
  "link|img|iframe|object|embed|source|video|audio|input|image|use|track";
const TAG_RE = new RegExp(`<(?:${RESOURCE_TAGS})\\b[^>]*>`, "gi");
const ATTR_RE =
  /\b(?:src|href|data|srcset|poster|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const EXTERNAL = /^\s*(?:https?:)?\/\//i;

/**
 * Pure. Returns a list of problems; an empty list means the page may be put.
 * @param {unknown} html
 * @returns {string[]}
 */
export function validateSampleHtml(html) {
  if (typeof html !== "string" || html.length === 0) return ["page is empty"];
  const problems = [];
  if (!html.includes(ROBOTS_META)) problems.push(`missing ${ROBOTS_META}`);
  if (!html.includes(REMOVAL_FOOTER))
    problems.push("missing the exact removal footer sentence");
  if (/<script\b/i.test(html)) problems.push("contains <script");
  for (const tag of html.match(TAG_RE) ?? []) {
    for (const m of tag.matchAll(ATTR_RE)) {
      const value = m[1] ?? m[2] ?? m[3] ?? "";
      if (EXTERNAL.test(value)) {
        problems.push(
          `external resource URL in ${tag.slice(0, 40).replace(/\s+/g, " ")}`
        );
      }
    }
  }
  // CSS can pull external resources without a tag attribute.
  if (/url\(\s*["']?\s*(?:https?:)?\/\//i.test(html))
    problems.push("external url() in CSS");
  if (/@import\b/i.test(html)) problems.push("@import in CSS");
  // A meta refresh is the one redirect the CSP does not stop; <base> is
  // already blocked by base-uri 'none' but is refused here as well.
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i.test(html))
    problems.push("meta refresh");
  if (/<base\b/i.test(html)) problems.push("<base tag");
  return problems;
}

/**
 * Pure. The exact commands for a human to run from workers/authichain-com.
 * @param {string} token
 * @param {string} file path of the validated page
 */
export function buildPutCommand(token, file) {
  if (!TOKEN_PATTERN.test(token))
    throw new Error("token does not match the route pattern");
  const quoted = `'${String(file).replace(/'/g, "'\\''")}'`;
  return `npx wrangler kv key put --binding ${BINDING} --remote --ttl ${TTL_SECONDS} --path ${quoted} ${token}`;
}

export function buildDeleteCommand(token) {
  if (!TOKEN_PATTERN.test(token))
    throw new Error("token does not match the route pattern");
  return `npx wrangler kv key delete --binding ${BINDING} --remote ${token}`;
}

function main(argv) {
  const file = argv[2];
  if (!file) {
    console.error("usage: node put-sample-passport.mjs <page.html>");
    return 2;
  }
  const problems = validateSampleHtml(readFileSync(file, "utf8"));
  if (problems.length > 0) {
    console.error("REFUSED. Fix the page, then run again:");
    for (const p of problems) console.error(` - ${p}`);
    return 1;
  }
  const token = generateToken();
  console.log(
    "Page passes the checks. Nothing has been put. Run from workers/authichain-com:\n"
  );
  console.log(buildPutCommand(token, file));
  console.log(
    `\nURL (secret, send only to the one recipient): https://authichain.com/x/${token}`
  );
  console.log(
    `Removal (a 'remove' reply, within 2 business days, then log it):\n${buildDeleteCommand(token)}`
  );
  console.log("A page that names a third party needs Zac's go before the put.");
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main(process.argv));
}
