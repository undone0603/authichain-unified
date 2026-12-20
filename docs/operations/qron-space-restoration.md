# qron.space restoration through AuthiChain

**Status:** AuthiChain Worker redirect code is on a feature branch. Registrar forwarding has not been configured or verified. No qron.space Cloudflare zone exists in the currently connected Cloudflare account.

## Traffic path

The lowest verified purchase path is the existing AuthiChain pricing page:
- https://authichain.com/pricing — free sample and $29 QRON Starter checkout
- https://authichain.com/checkout/starter — direct $29 one-time checkout entry

There is no working /book sales-call route, so do not redirect visitors there.

After release, AuthiChain serves only the exact sales entry path:
- GET /qron → HTTP 302 to /pricing?utm_source=qron_space&utm_medium=domain_redirect&utm_campaign=qron_restore
- HEAD /qron receives the same redirect; other methods return 405.
- The handler ignores caller-supplied query strings and only runs on authichain.com.
- Other /qron/* paths are deliberately not intercepted. The existing application binding and more-specific Living QR route retain ownership of application paths such as /qron/{slug} and the canonical /qron/r/{object_id} scan endpoint.

## Registrar/DNS cutover — HOLD

The current qron.space response is a Namecheap parking/auction page. The connected Cloudflare account has an active authichain.com zone but no qron.space zone.

**Do not add URL Redirect records for @ or www yet.** Namecheap's URL Redirect is a hostname-level forwarding rule, not a selective path router. Without a trailing destination slash it drops incoming path suffixes; with a trailing slash it preserves the path suffix, but it still applies the redirect at the hostname. Namecheap documents that specific subfolder forwarding must be configured on the hosting side, not as a registrar URL Redirect. Its forwarding options are 301, 302, or masked forwarding—not a method-preserving 307. Those limitations matter because qron.space has existing application and payment paths, including /generate, /starmap, /sky/{id}, /api/starmap/checkout, and /api/starmap/fulfill. A blanket registrar redirect can break QRON generation, existing Nightstamp pages, and checkout/fulfillment flows.

The safe restoration requires a path-aware route at the authoritative hosting layer. The current Cloudflare account has no qron.space zone, so that route cannot be attached there yet. A follow-up cutover must first provision the zone and deliberately move the domain's nameservers, then route qron.space and www.qron.space to the existing Worker. The Worker must redirect only the host root to the pricing CTA and proxy legacy application paths with method, body, and query string preserved. No nameserver change or registrar forwarding has been made as part of this PR.

## Verification after a path-aware domain cutover

Do not use a registrar-level URL Redirect as a substitute for the path-aware Worker route. After the zone, nameserver, and Worker-route cutover has been separately authorized and configured, verify all of the following:

1. GET https://qron.space/ and https://www.qron.space/ reach the fixed AuthiChain pricing CTA.
2. GET /generate, /starmap, and /sky/{id} continue to reach their existing application handlers.
3. Existing Living QR scan URLs continue to return their signed verification decision, not pricing HTML.
4. Exercise /api/starmap/generate and /api/starmap/checkout only in a non-production test harness; do not initiate a live checkout as part of a DNS smoke test.
5. Verify /api/starmap/fulfill retains its session_id query and reaches the existing fulfillment handler.

Do not declare qron.space restored until the root sales CTA and legacy route preservation have both been independently verified.
 
## Release boundaries

- This change reuses the deployed authichain-com Worker. It does not create a second Qron application or database.
- Registrar URL forwarding is not controlled by the currently connected Cloudflare account.
- Do not declare qron.space restored until the registrar redirect, Worker redirect, and final pricing page have all been verified.
