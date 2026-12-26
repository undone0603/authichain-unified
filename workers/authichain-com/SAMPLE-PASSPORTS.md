# Private sample passports (`GET https://authichain.com/x/<token>`)

A sample page for one named recipient, hosted privately. The token is the only
access control, so the link is a secret.

## How it works

- Route: `src/sample-passport-route.ts`, wired in `src/index.ts`. Apex host
  only, answered before every other route. Other hosts and methods other than
  GET/HEAD get the standard 404.
- Storage: KV namespace `authichain-sample-passports`
  (id `eca61e8724df4dd2a3aa1122e408aae0`), binding `SAMPLE_PASSPORT_KV`. The
  value is the full static HTML for one sample.
- Until a key is put, every `/x/...` URL is the standard 404.
- Fail closed: a token that is not 22 to 64 base64url characters (no KV read), no KV
  entry, a KV error, or stored HTML missing the exact robots meta tag or the
  exact removal footer all answer the standard 404. Every one of those 404s also
  carries `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer`
  and `Cache-Control: private, no-store`.
- 200 headers: `X-Robots-Tag: noindex, nofollow, noarchive`,
  `Cache-Control: private, no-store`, a CSP that blocks scripts and outbound
  requests, `Referrer-Policy: no-referrer`.
- No sitemap entry, no robots.txt line, no internal link, no og/twitter tags, no
  analytics. Cloudflare Workers logs (observability is on) record the request
  URL, which includes the token; treat those logs as sensitive.

## Putting a sample (a human runs this; nothing here runs the put)

1. Get Zac's go if the page names a third party. Publishing is on the approval
   list.
2. `node workers/authichain-com/scripts/put-sample-passport.mjs page.html`
   validates the page (robots meta, removal footer, no `<script`, no meta
   refresh or `<base>`, no external resources), generates a 128-bit token with `crypto.getRandomValues`, and
   prints the exact command. Run it from `workers/authichain-com`:

       npx wrangler kv key put --binding SAMPLE_PASSPORT_KV --remote --ttl 2592000 --path 'page.html' <token>

   `--ttl 2592000` is 30 days, so the page deletes itself.
3. Confirm with one GET of `https://authichain.com/x/<token>`: 200 and the
   headers above. Then send the URL to the one recipient.

## Removal and extension

- A reply of "remove": run `npx wrangler kv key delete --binding SAMPLE_PASSPORT_KV --remote <token>`
  within 2 business days and log it (who, when, token prefix only).
- Extension past 30 days happens only when PM or Zac re-puts the key (a fresh
  `--ttl`). The route never extends a key.
- Rollback of the whole feature: redeploy the previous Worker version. Keys
  remain in KV until their TTL; delete them with the command above.
