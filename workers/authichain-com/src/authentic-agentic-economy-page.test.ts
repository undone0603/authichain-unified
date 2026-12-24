import { describe, expect, it } from "vitest";
import {
  AUTHENTIC_AGENTIC_ECONOMY,
  isAuthenticAgenticEconomyPath,
  renderAuthenticAgenticEconomyPage,
} from "./authentic-agentic-economy-page";

describe("autonomous software trust positioning page", () => {
  it("recognizes only the canonical path", () => {
    expect(isAuthenticAgenticEconomyPath("/authentic-agentic-economy")).toBe(true);
    expect(isAuthenticAgenticEconomyPath("/authentic-agentic-economy/")).toBe(true);
    expect(isAuthenticAgenticEconomyPath("/agentic-economy")).toBe(false);
    expect(isAuthenticAgenticEconomyPath("/x402")).toBe(false);
    expect(isAuthenticAgenticEconomyPath("/")).toBe(false);
  });

  it("renders the trust and economic coordination position with live interfaces", () => {
    const html = renderAuthenticAgenticEconomyPage();
    expect(html).toContain("Autonomous software needs verifiable trust.");
    expect(html).toContain("trust and economic coordination layer for autonomous software");
    expect(html).toContain("Discover. Authorize. Execute. Verify. Settle.");
    expect(html).toContain('href="/mcp/install"');
    expect(html).toContain('href="/.well-known/agent-card.json"');
    expect(html).toContain('href="/api/agent-store/catalog"');
    expect(html).toContain('href="/pricing"');
    expect(html).toContain("$250");
    expect(html).toContain("independently confirmed settled payment");
    expect(html).toContain("Agent-generated evidence is not independent acceptance.");
    expect(html).toContain("human action");
    expect(html).not.toContain('href="/api/checkout');
    expect(html).toContain('<main id="main">');
    expect(html).toContain('rel="canonical" href="https://authichain.com/authentic-agentic-economy"');
  });

  it("cites public research without claiming AuthiChain authored it", () => {
    const html = renderAuthenticAgenticEconomyPage();
    expect(html).toContain("arxiv.org/abs/2602.14219");
    expect(html).toContain("abstract_id=6068907");
    expect(html).toContain("ERC8004SPEC.md");
    expect(html).toContain("not AuthiChain whitepapers");
    expect(html).toContain("not an ERC-8004 implementation claim");
    expect(html).not.toContain("FedRAMP");
    expect(html).not.toContain("NSF award");
    expect(html.toLowerCase()).not.toContain("facilitator.payai");
  });

  it("emits the new Organization slogan in JSON-LD", () => {
    const html = renderAuthenticAgenticEconomyPage();
    expect(html).toContain('"slogan":"Trust infrastructure for the autonomous software economy"');
    expect(html).toContain('"@type":"Article"');
    expect(html).toContain('"@type":"FAQPage"');
    expect(AUTHENTIC_AGENTIC_ECONOMY.canonicalUrl).toBe(
      "https://authichain.com/authentic-agentic-economy"
    );
  });
});
