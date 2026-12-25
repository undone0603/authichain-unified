# Digital Lenticular QR Reveal

The browser-based reveal UI is available at /lenticular/{object_id}. It accepts an existing QRON object identifier; it does not create a presentation, consume generation credits, or invoke payment services.

## Open an existing presentation

Given the objectId returned by an existing QronPresentation, open:

    const revealUrl =
      "https://authichain.com/lenticular/" + encodeURIComponent(presentation.object_id);

Optional display-only query parameters are title, image (HTTPS or same-origin absolute path), and issuer. Do not put customer information, credentials, private serials, or secrets in the URL.

## Runtime behavior

- The page constructs the canonical apex resolver URL for the existing object ID: https://authichain.com/qron/r/{object_id}.
- A standard high-contrast QR is generated in the browser with error correction H and a four-module quiet zone.
- The card reveals the QR using a manual button, desktop pointer movement, or device tilt after the user explicitly enables motion permission.
- Same-device verification performs a fresh GET to the apex resolver with cache: no-store, no credentials, and redirect rejection.
- The page displays a positive result only for HTTP 200 with valid: true, decision: verified, and the exact AuthiChain Verification Decision v1 contract.
- The QR remains a public resolver URL. The visual effect is not optical secrecy, an access-control mechanism, or evidence of physical product presence.

## Important distinctions

image_issued content and free-sample images are not signed presentations. The screen can still display the resolver's actual non-positive result, but it must not label those images as verified. A 404 means no stored presentation was found, not that the item is counterfeit. A resolver outage is an availability failure, not a negative authenticity finding.

The feature intentionally does not call /api/v1/agent-verify, paid MCP verify, x402, checkout, /api/generate, or any wallet API.

## Local verification

    pnpm exec vitest run src/lib/digital-lenticular.test.ts
    pnpm exec prettier --check src/lib/digital-lenticular.ts src/lib/digital-lenticular.test.ts src/components/DigitalLenticularQr.tsx src/app/lenticular/[id]/page.tsx docs/agent-adoption/digital-lenticular-qr.md

Run the QR scanner-in-the-loop tests separately when changing QR rendering; the existing renderer/decoder gate lives under src/lib/qron-studio/.
