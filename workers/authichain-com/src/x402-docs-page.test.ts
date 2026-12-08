import { describe, expect, it } from "vitest";
import { planPaymentLink, planUsd } from "../../../src/lib/plans";
import { X402_PUBLISHED_PAY_TO } from "../../../src/lib/x402";
import { X402_AGENT_PACK_PRICE_ID } from "../../../src/lib/x402-agent-pack";
import {
  isX402DocsPath,
  renderX402DocsPage,
  X402_PUBLIC,
} from "./x402-docs-page";

function httpsUrl(raw: string): URL {
  const url = new URL(raw);
  expect(url.protocol).toBe("https:");
  return url;
}

describe("x402 public docs page", () => {
  it("matches the published live rail (payTo, Base USDC, $0.05)", () => {
    expect(X402_PUBLIC.payTo).toBe(X402_PUBLISHED_PAY_TO);
    expect(X402_PUBLIC.payTo.toLowerCase()).not.toBe(
      "0xaebfa6b08fb25b59748c93273ab8880e20ffe437" // pragma: allowlist secret
    );
    expect(X402_PUBLIC.asset).toBe(
      "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
    );
    expect(X402_PUBLIC.payTo.toLowerCase()).not.toBe(
      "0xbad4e580ce467a4b22237ed4ad9746e718ed2b0d"
    );
    expect(X402_PUBLIC.chainId).toBe("8453");
    expect(X402_PUBLIC.priceUsd).toBe("$0.05");
    expect(X402_PUBLIC.healthUrl).toBe(
      "https://authichain.com/api/x402/health"
    );
    expect(X402_PUBLIC.catalogUrl).toBe(
      "https://authichain.com/api/x402/catalog"
    );
    expect(X402_PUBLIC.wellKnownUrl).toBe(
      "https://authichain.com/.well-known/x402.json"
    );
    expect(X402_PUBLIC.fanoutUrl).toBe(
      "https://authichain.com/.well-known/x402"
    );
    expect(X402_PUBLIC.openApiUrl).toBe("https://authichain.com/openapi.json");
    expect(X402_PUBLIC.legalEntity).toBe("ZACHARY KIETZMAN");
    expect(X402_PUBLIC.identityUrl).toContain("WEB3_IDENTITY.md");
    expect(X402_PUBLIC.tokenomicsUrl).toContain("AGENT_TOKENOMICS_x402.md");
  });

  it("recognizes /x402 and /docs/x402 only", () => {
    expect(isX402DocsPath("/x402")).toBe(true);
    expect(isX402DocsPath("/docs/x402")).toBe(true);
    expect(isX402DocsPath("/api/x402")).toBe(false);
    expect(isX402DocsPath("/api/x402/health")).toBe(false);
    expect(isX402DocsPath("/dpp")).toBe(false);
  });

  it("renders HTML with health + unpaid 402 curls and no facilitator URL", () => {
    const html = renderX402DocsPage();
    expect(html).toContain("<title>x402 agent pay — AuthiChain</title>");
    expect(html).toContain(X402_PUBLIC.payTo);
    expect(html).toContain(X402_PUBLIC.asset);
    expect(html).toContain("curl -sS https://authichain.com/api/x402/health");
    expect(html).toContain("curl -sS https://authichain.com/api/x402/catalog");
    expect(html).toContain(
      "curl -sS -i -X POST https://authichain.com/api/x402"
    );
    expect(html).toContain("HTTP 402");
    expect(html).toContain("An empty body is the unpaid HTTP 402");
    expect(html).toContain("An empty body is always the 402 challenge");
    expect(html).toContain("It is not a paid receipt");
    expect(html).toContain("free: true");
    expect(html).toContain("settlement: null");
    expect(html).toContain("<dt>Free allowance</dt>");
    expect(html).toContain("A non-UUID sealId is HTTP 400 before payment");
    expect(html).not.toContain(
      "An unpaid <code>POST</code> receives <code>HTTP 402 Payment Required</code>"
    );
    expect(html).not.toContain('{"sealId":"demo"}');
    expect(html).toContain("extensions.bazaar");
    expect(html).toContain("accepts[0].outputSchema.input");
    expect(html).toContain("accepts[0].outputSchema.output");
    expect(html).toContain("PAYMENT-REQUIRED");
    expect(html).toContain("x402Version: 2");
    expect(html).toContain("application/ld+json");
    expect(html).toContain(X402_PUBLIC.catalogUrl);
    expect(html).toContain(X402_PUBLIC.fanoutUrl);
    expect(html).toContain(X402_PUBLIC.openApiUrl);
    expect(html).toContain("<dt>Well-known (no extension)</dt>");
    expect(html).not.toContain("<dt>Fan-out</dt>");
    expect(html).toContain("<dt>OpenAPI</dt>");
    expect(html).not.toContain("github.com/undone0603");
    expect(html).toContain("<dt>Wallets</dt><dd class=\"mono\"><a href=\"" + X402_PUBLIC.wellKnownUrl);
    expect(html).toContain("$QRON is not this rail");
    expect(html).toContain('rel="alternate"');
    expect(html).toContain("ZACHARY KIETZMAN");
    expect(html).not.toMatch(/AuthiChain Inc/i);
    expect(html.toLowerCase()).not.toContain("facilitator.payai");
    expect(html).not.toMatch(/X402_FACILITATOR_URL/);
    expect(html).not.toMatch(/0x[a-fA-F0-9]{64}/);
  });


  it("hides Stripe prepaid offer until all exact production pack settings are enabled", () => {
    const action = 'action="https://authichain.com/checkout/x402_agent_credits_120"';
    expect(renderX402DocsPage()).not.toContain(action);
    expect(renderX402DocsPage({
      X402_PACK_ENABLED: "true",
      X402_PACK_PRICE_ID: "price_other",
      X402_PACK_CREDITS: "120",
    })).not.toContain(action);
    expect(renderX402DocsPage({
      X402_PACK_ENABLED: "false",
      X402_PACK_PRICE_ID: X402_AGENT_PACK_PRICE_ID,
      X402_PACK_CREDITS: "120",
    })).not.toContain(action);
  });

  it("exposes the safe confirmed-email prepaid checkout only when ready", () => {
    const html = renderX402DocsPage({
      X402_PACK_ENABLED: "true",
      X402_PACK_PRICE_ID: X402_AGENT_PACK_PRICE_ID,
      X402_PACK_CREDITS: "120",
    });
    expect(html).toContain('action="https://authichain.com/checkout/x402_agent_credits_120"');
    expect(html).toContain('id="x402-agent-pack-checkout"');
    expect(html).toContain('method="post"');
    expect(html).toContain("120 prepaid agent verifications — $5 once");
    expect(html).toContain("confirmed and match the checkout email");
    expect(html).toContain("Checkout redirect is not a receipt or a credit grant");
    expect(html).toContain("not a USDC settlement");
    expect(html).toContain("Buy 120 verification credits — $5");
  });

  it("uses semantic landmarks and restyleable --ac-* tokens", () => {
    const html = renderX402DocsPage();
    expect(html).toContain('<main id="main">');
    expect(html).toContain('<header class="nav">');
    expect(html).toContain('<footer class="site">');
    expect(html).toContain("--ac-accent: #4F46E5");
    expect(html).toContain("--ac-rail: #0b1220");
    expect(html).toContain("Plus Jakarta Sans");
    expect(html).toContain('href="/pricing"');
    expect(html).toContain('name="email"');
    expect(html).toContain('action="https://authichain.com/checkout/dpp_readiness"');
    expect(html).toContain('action="https://authichain.com/checkout/strainchain_passport"');
    expect(html).not.toContain('action="https://authichain.com/checkout/strainchain_farm"');
    expect(html).not.toMatch(/href=["']\/api\/checkout/);
    expect(html).not.toMatch(/href=["']\/protocol\/checkout/);
    expect(html).not.toContain("GET /api/checkout");

    const passport = planPaymentLink("strainchain_passport");
    const farm = planPaymentLink("strainchain_farm");
    const dpp = planPaymentLink("dpp_readiness");
    expect(passport).toBeTruthy();
    expect(farm).toBeTruthy();
    expect(dpp).toBeTruthy();
    expect(httpsUrl(passport!).hostname).toBe("authichain.com");
    expect(httpsUrl(farm!).hostname).toBe("authichain.com");
    expect(httpsUrl(dpp!).hostname).toBe("authichain.com");
    expect(html).toContain(`href="${passport}"`);
    expect(html).not.toContain(`href="${farm}"`);
    expect(html).toContain(`href="${dpp}"`);
    expect(html).not.toContain(`Pay $${planUsd("strainchain_farm")} on Stripe`);
    expect(html).not.toContain("StrainChain Farm");
  });
});
