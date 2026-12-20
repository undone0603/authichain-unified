# qron.space restoration through AuthiChain

**Status:** AuthiChain Worker redirect code is on a feature branch. Registrar forwarding has not been configured or verified. No qron.space Cloudflare zone exists in the currently connected Cloudflare account.

## Traffic path

The lowest verified purchase path is the existing AuthiChain pricing page:
- https://authichain.com/pricing — free sample and $29 QRON Starter checkout
- https://authichain.com/checkout/starter — direct $29 one-time checkout entry

There is no working /book sales-call route, so do not redirect visitors there.

After release, AuthiChain serves:
- GET /qron → HTTP 302 to /pricing?utm_source=qron_space&utm_medium=domain_redirect&utm_campaign=qron_restore
- GET /qron/* → the same fixed destination
- HEAD is supported; other methods return 405.
- The handler ignores caller-supplied query strings and only runs on authichain.com.

The separate registrar-side redirect must send both the root and www hostname to https://authichain.com/qron?src=qron_space with an unmasked HTTP 302. Do not add a new A record pointing at a dummy IP or attempt to create a Cloudflare zone unless the nameservers are deliberately moved.

## Namecheap forwarding

The current public qron.space response is a Namecheap parking/auction page. The connected Cloudflare account has an active authichain.com zone but no qron.space zone.

If Namecheap is authoritative for qron.space DNS (BasicDNS, PremiumDNS, or FreeDNS), configure URL Redirect records there:
1. Root host @: URL Redirect, destination https://authichain.com/qron?src=qron_space, unmasked, HTTP 302.
2. Host www: same destination and redirect type.
3. Remove/replace conflicting parking or URL-forward records for those hostnames; do not change nameservers unless that is an intentional registrar/DNS cutover.

Use a destination without a trailing slash so Namecheap does not preserve incoming subpaths such as /generate; every legacy Qron path is intentionally routed into the same pricing funnel. If Namecheap is not authoritative, apply the equivalent redirect at the provider currently serving authoritative DNS.

## Verification after the registrar change and AuthiChain release

Run:

    curl -sS -D - -o /dev/null https://qron.space/
    curl -sS -D - -o /dev/null https://www.qron.space/
    curl -sS -D - -o /dev/null https://qron.space/generate

Each request should first return an unmasked 302 whose Location targets https://authichain.com/qron?src=qron_space (or a query-equivalent Namecheap Location). Then run:

    curl -sS -L -o /tmp/qron-restore.html -w 'FINAL_STATUS=%{http_code}\nFINAL_URL=%{url_effective}\n' https://qron.space/generate
    grep -E 'QRON Starter|Free|Pricing|100 AI QR generations' /tmp/qron-restore.html

The final URL should be https://authichain.com/pricing?utm_source=qron_space&utm_medium=domain_redirect&utm_campaign=qron_restore and the response should be HTTP 200 with the free-sample and $29 Starter options. A 200 response from the current Namecheap parking page is not a successful restoration.

## Release boundaries

- This change reuses the deployed authichain-com Worker. It does not create a second Qron application or database.
- Registrar URL forwarding is not controlled by the currently connected Cloudflare account.
- Do not declare qron.space restored until the registrar redirect, Worker redirect, and final pricing page have all been verified.
